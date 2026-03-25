import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import type { AppConfig } from "../utils/env.js";
import type { AtkAdapter, PlaceSpotOrderRequest } from "./interfaces.js";
import type {
  BalanceSnapshot,
  FeeRate,
  SpotInstrument,
  SpotOrderbook,
  SpotTicker,
  SpotTradeResult,
} from "../types/domain.js";
import { ExecutionError } from "../utils/errors.js";

type ToolPayload = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toArray(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null);
  }
  return [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function firstDataRow(payload: ToolPayload): Record<string, unknown> {
  const unwrapped = unwrapPayload(payload);
  const direct = toArray(unwrapped.data);
  if (direct.length > 0) return direct[0];
  const rows = toArray(unwrapped);
  if (rows.length > 0) return rows[0];
  return {};
}

function unwrapPayload(payload: ToolPayload): ToolPayload {
  if (isRecord(payload.data)) {
    return asRecord(payload.data);
  }
  return payload;
}

export class AtkMcpAdapter implements AtkAdapter {
  private client?: Client;
  private transport?: StdioClientTransport;

  public constructor(private readonly config: AppConfig) {}

  public async getTradingBalances(assets?: string[]): Promise<BalanceSnapshot[]> {
    const payload = await this.call("account_get_balance", {
      ccy: assets?.length ? assets.join(",") : undefined,
    });

    const rows = toArray(unwrapPayload(payload).data);
    const balances: BalanceSnapshot[] = [];
    for (const row of rows) {
      const details = toArray(row.details);
      if (details.length === 0 && row.ccy) {
        balances.push({
          asset: String(row.ccy).toUpperCase(),
          available: asString(row.availBal) ?? asString(row.cashBal) ?? asString(row.bal) ?? "0",
          account: "trading",
        });
        continue;
      }
      for (const detail of details) {
        balances.push({
          asset: String(detail.ccy).toUpperCase(),
          available: asString(detail.availBal) ?? asString(detail.cashBal) ?? asString(detail.availEq) ?? "0",
          account: "trading",
        });
      }
    }
    return balances;
  }

  public async getFundingBalances(assets?: string[]): Promise<BalanceSnapshot[]> {
    const payload = await this.call("account_get_asset_balance", {
      ccy: assets?.length ? assets.join(",") : undefined,
    });
    return toArray(unwrapPayload(payload).data).map((row) => ({
      asset: String(row.ccy).toUpperCase(),
      available: asString(row.availBal) ?? asString(row.bal) ?? "0",
      account: "funding" as const,
    }));
  }

  public async transfer(params: {
    asset: string;
    amount: string;
    from: "trading" | "funding";
    to: "trading" | "funding";
  }): Promise<{ transferId?: string; raw: Record<string, unknown> }> {
    const payload = await this.call("account_transfer", {
      ccy: params.asset,
      amt: params.amount,
      from: params.from === "funding" ? "6" : "18",
      to: params.to === "funding" ? "6" : "18",
    });
    const row = firstDataRow(payload);
    return {
      transferId: asString(row.transId) ?? asString(row.clientId),
      raw: row,
    };
  }

  public async getFeeRate(instType: "SPOT"): Promise<FeeRate> {
    const toolCandidates = ["account_get_trade_fee", "account_get_fee_rates"];
    for (const toolName of toolCandidates) {
      try {
        const payload = await this.call(toolName, { instType });
        const row = firstDataRow(payload);
        return {
          maker: asString(row.maker) ?? asString(row.makerU) ?? "0.001",
          taker: asString(row.taker) ?? asString(row.takerU) ?? "0.001",
          raw: { toolName, ...row },
        };
      } catch (error) {
        if (!(error instanceof ExecutionError)) {
          throw error;
        }
      }
    }

    return {
      maker: "0.001",
      taker: "0.001",
      raw: { fallback: true, reason: "No fee-rate tool available from current ATK session." },
    };
  }

  public async getSpotInstruments(): Promise<SpotInstrument[]> {
    const payload = await this.call("market_get_instruments", { instType: "SPOT" });
    return toArray(unwrapPayload(payload).data).map((row) => ({
      instId: String(row.instId),
      baseAsset: String(row.baseCcy).toUpperCase(),
      quoteAsset: String(row.quoteCcy).toUpperCase(),
      tickSize: asString(row.tickSz),
      lotSize: asString(row.lotSz),
      raw: row,
    }));
  }

  public async getTicker(instId: string): Promise<SpotTicker> {
    const payload = await this.call("market_get_ticker", { instId });
    const row = firstDataRow(payload);
    return {
      instId,
      last: asString(row.last) ?? "0",
      bid: asString(row.bidPx) ?? asString(row.last) ?? "0",
      ask: asString(row.askPx) ?? asString(row.last) ?? "0",
      raw: row,
    };
  }

  public async getOrderbook(instId: string, depth = 5): Promise<SpotOrderbook> {
    const payload = await this.call("market_get_orderbook", { instId, sz: depth });
    const row = firstDataRow(payload);
    const asks = Array.isArray(row.asks) ? row.asks : [];
    const bids = Array.isArray(row.bids) ? row.bids : [];
    return {
      instId,
      asks: asks.map((level) => ({
        price: String((level as unknown[])[0] ?? "0"),
        size: String((level as unknown[])[1] ?? "0"),
      })),
      bids: bids.map((level) => ({
        price: String((level as unknown[])[0] ?? "0"),
        size: String((level as unknown[])[1] ?? "0"),
      })),
      raw: row,
    };
  }

  public async placeSpotOrder(request: PlaceSpotOrderRequest): Promise<SpotTradeResult> {
    const payload = await this.call("spot_place_order", request as unknown as Record<string, unknown>);
    const row = firstDataRow(payload);
    return {
      orderId: asString(row.ordId) ?? asString(row.orderId) ?? "unknown_spot_order",
      filledTargetAmount: asString(row.accFillSz) ?? asString(row.fillSz),
      filledSourceAmount: asString(row.fillNotionalUsd) ?? asString(row.fillQuoteSz),
      avgPrice: asString(row.avgPx),
      raw: row,
    };
  }

  private async ensureConnected(): Promise<Client> {
    if (this.client) {
      return this.client;
    }

    this.transport = new StdioClientTransport({
      command: this.config.atkCommand,
      args: this.config.atkArgs,
      cwd: this.config.atkCwd,
      env: {
        ...process.env,
      } as Record<string, string>,
      stderr: "inherit",
    });
    this.client = new Client({
      name: "omni-chain-intent-agent",
      version: "1.0.0",
    });
    await this.client.connect(this.transport);
    await this.client.listTools();
    return this.client;
  }

  private async call(name: string, args: Record<string, unknown>): Promise<ToolPayload> {
    const client = await this.ensureConnected();
    const response = await client.callTool({ name, arguments: args });
    if ("isError" in response && response.isError) {
      const content = "content" in response && Array.isArray(response.content)
        ? response.content
        : [];
      const text = content.find(
        (item): item is { type: "text"; text: string } =>
          isRecord(item) && item.type === "text" && typeof item.text === "string",
      )?.text;
      throw new ExecutionError(`ATK tool ${name} failed.`, { tool: name, response: text ?? response });
    }

    if ("structuredContent" in response && response.structuredContent) {
      return this.normalizePayload(asRecord(response.structuredContent));
    }
    if ("toolResult" in response) {
      return this.normalizePayload(asRecord(response.toolResult));
    }
    if ("content" in response) {
      const content = Array.isArray(response.content) ? response.content : [];
      const text = content.find(
        (item): item is { type: "text"; text: string } =>
          isRecord(item) && item.type === "text" && typeof item.text === "string",
      )?.text;
      if (text) {
        try {
          return this.normalizePayload(JSON.parse(text));
        } catch {
          return { data: [], text };
        }
      }
    }
    return { data: [] };
  }

  private normalizePayload(payload: ToolPayload): ToolPayload {
    if (Array.isArray(payload.data) || isRecord(payload.data)) {
      return payload;
    }
    if (Array.isArray(payload)) {
      return { data: payload };
    }
    return payload;
  }
}
