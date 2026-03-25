import { createHmac } from "node:crypto";

import type { AppConfig } from "../utils/env.js";
import type { NativeOkxAdapter, EstimateConvertQuoteRequest, PlaceConvertOrderRequest, PlaceWithdrawalRequest } from "./interfaces.js";
import type {
  AddressKind,
  ConvertQuote,
  ConvertTradeResult,
  SupportedChain,
  WithdrawalOption,
  WithdrawalResult,
  WithdrawalStatus,
} from "../types/domain.js";
import { ExecutionError, ValidationError } from "../utils/errors.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function mapChain(chainLabel: string): { chain: SupportedChain; kind: AddressKind } | undefined {
  const normalized = chainLabel.toLowerCase();
  if (normalized.includes("sol")) return { chain: "solana", kind: "solana" };
  if (normalized.includes("base")) return { chain: "base", kind: "evm" };
  if (normalized.includes("arb")) return { chain: "arbitrum", kind: "evm" };
  if (normalized.includes("optim")) return { chain: "optimism", kind: "evm" };
  if (normalized.includes("erc20") || normalized.includes("eth-") || normalized.includes("ethereum")) {
    return { chain: "ethereum", kind: "evm" };
  }
  return undefined;
}

export class OkxNativeRestAdapter implements NativeOkxAdapter {
  public constructor(private readonly config: AppConfig) {}

  public async estimateConvertQuote(request: EstimateConvertQuoteRequest): Promise<ConvertQuote> {
    const side = "buy";
    const payload = await this.privateRequest("POST", "/api/v5/asset/convert/estimate-quote", {
      baseCcy: request.toAsset,
      quoteCcy: request.fromAsset,
      side,
      rfqSz: request.amount,
      rfqSzCcy: request.fromAsset,
      convertMode: "0",
    });

    const row = this.firstRow(payload);
    const quoteTime = Number(asString(row.quoteTime) ?? "0");
    const ttlMs = Number(asString(row.ttlMs) ?? "0");

    return {
      quoteId: asString(row.quoteId) ?? "unknown_quote",
      fromAsset: request.fromAsset,
      toAsset: request.toAsset,
      side,
      fromAmount: asString(row.quoteSz) ?? request.amount,
      toAmount: asString(row.baseSz) ?? "0",
      price: asString(row.cnvtPx),
      validUntil: ttlMs > 0 && quoteTime > 0 ? new Date(quoteTime + ttlMs).toISOString() : undefined,
      raw: row,
    };
  }

  public async placeConvertOrder(request: PlaceConvertOrderRequest): Promise<ConvertTradeResult> {
    const payload = await this.privateRequest("POST", "/api/v5/asset/convert/trade", {
      quoteId: request.quoteId,
      baseCcy: request.toAsset,
      quoteCcy: request.fromAsset,
      side: "buy",
      sz: request.amount,
      szCcy: request.fromAsset,
      convertMode: "0",
    });
    const row = this.firstRow(payload);
    return {
      orderId: asString(row.tradeId) ?? "unknown_convert_trade",
      filledTargetAmount: asString(row.fillBaseSz),
      raw: row,
    };
  }

  public async getWithdrawalOptions(asset: string): Promise<WithdrawalOption[]> {
    const payload = await this.privateRequest("GET", "/api/v5/asset/currencies", undefined, { ccy: asset });
    const options = this.rows(payload)
      .map((row): WithdrawalOption | undefined => {
        const chainLabel = asString(row.chain);
        if (!chainLabel) return undefined;
        const mapped = mapChain(chainLabel);
        if (!mapped) return undefined;
        return {
          asset,
          chain: mapped.chain,
          chainLabel,
          chainKind: mapped.kind,
          feeAmount: asString(row.fee) ?? asString(row.minFee) ?? "0",
          feeAsset: asset,
          minWithdrawal: asString(row.minWd) ?? "0",
          maxWithdrawal: asString(row.maxWd),
          canWithdraw: row.canWd === true || row.canWd === "true",
          requiresTag: row.needTag === true || row.needTag === "true",
          estimatedDurationSeconds: this.estimateWithdrawalDuration(mapped.chain),
          raw: row,
        } satisfies WithdrawalOption;
      });
    return options.filter((item): item is WithdrawalOption => item !== undefined);
  }

  public async submitWithdrawal(request: PlaceWithdrawalRequest): Promise<WithdrawalResult> {
    const payload = await this.privateRequest("POST", "/api/v5/asset/withdrawal", {
      ccy: request.asset,
      amt: request.amount,
      dest: "4",
      toAddr: request.address,
      chain: request.chain,
      rcvrInfo: {
        walletType: "private",
      },
    });
    const row = this.firstRow(payload);
    return {
      withdrawalId: asString(row.wdId) ?? "unknown_withdrawal",
      state: asString(row.state),
      raw: row,
    };
  }

  public async getWithdrawalStatus(withdrawalId: string): Promise<WithdrawalStatus> {
    const payload = await this.privateRequest("GET", "/api/v5/asset/deposit-withdraw-status", undefined, {
      wdId: withdrawalId,
    });
    const row = this.firstRow(payload);
    return {
      withdrawalId,
      state: asString(row.state) ?? "unknown",
      txId: asString(row.txId),
      raw: row,
    };
  }

  private async privateRequest(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
    query?: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    if (!this.config.okxApiKey || !this.config.okxSecretKey || !this.config.okxPassphrase) {
      throw new ValidationError("OKX credentials are required for native Asset/Convert operations.");
    }

    const search = query ? `?${new URLSearchParams(query).toString()}` : "";
    const requestPath = `${path}${search}`;
    const timestamp = new Date().toISOString();
    const bodyText = body ? JSON.stringify(body) : "";
    const prehash = `${timestamp}${method}${requestPath}${bodyText}`;
    const signature = createHmac("sha256", this.config.okxSecretKey).update(prehash).digest("base64");

    const response = await fetch(`${this.config.okxApiBaseUrl}${requestPath}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "OK-ACCESS-KEY": this.config.okxApiKey,
        "OK-ACCESS-SIGN": signature,
        "OK-ACCESS-PASSPHRASE": this.config.okxPassphrase,
        "OK-ACCESS-TIMESTAMP": timestamp,
        ...(this.config.okxSimulated ? { "x-simulated-trading": "1" } : {}),
      },
      body: bodyText || undefined,
    });

    const json = (await response.json()) as Record<string, unknown>;
    if (!response.ok || json.code !== "0") {
      throw new ExecutionError(`OKX REST request failed: ${path}`, {
        status: response.status,
        response: json,
      });
    }
    return json;
  }

  private rows(payload: Record<string, unknown>): Record<string, unknown>[] {
    return Array.isArray(payload.data)
      ? payload.data.filter(isRecord)
      : [];
  }

  private firstRow(payload: Record<string, unknown>): Record<string, unknown> {
    return this.rows(payload)[0] ?? {};
  }

  private estimateWithdrawalDuration(chain: SupportedChain): number {
    switch (chain) {
      case "solana":
        return 90;
      case "base":
      case "optimism":
      case "arbitrum":
        return 120;
      case "ethereum":
      default:
        return 600;
    }
  }
}
