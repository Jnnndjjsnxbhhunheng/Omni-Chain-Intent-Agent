import type { AppConfig } from "../utils/env.js";
import type { AddressKind, IntentRequest, SupportedChain, WithdrawalOption } from "../types/domain.js";
import { RiskError, ValidationError } from "../utils/errors.js";

const evmChains = new Set<SupportedChain>(["ethereum", "optimism", "arbitrum", "base"]);

export interface AddressValidationResult {
  address: string;
  kind: AddressKind;
}

export class RiskPolicyEngine {
  public constructor(private readonly config: AppConfig) {}

  public validateAddress(address: string): AddressValidationResult {
    if (/^0x[a-fA-F0-9]{40}$/.test(address)) {
      return { address, kind: "evm" };
    }
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
      return { address, kind: "solana" };
    }
    throw new ValidationError("Unsupported address format. Only EVM and Solana are supported in v1.", {
      address,
    });
  }

  public resolveCompatibleChains(intent: IntentRequest, addressKind: AddressKind): SupportedChain[] {
    if (intent.preferredChain) {
      if (!this.isChainCompatible(intent.preferredChain, addressKind)) {
        throw new ValidationError("Preferred chain does not match the destination address type.", {
          preferredChain: intent.preferredChain,
          addressKind,
        });
      }
      return [intent.preferredChain];
    }

    if (intent.destinationWalletType?.toLowerCase() === "phantom") {
      return intent.targetAsset === "SOL"
        ? ["solana"]
        : addressKind === "solana"
          ? ["solana"]
          : ["base", "optimism", "arbitrum", "ethereum"];
    }

    return addressKind === "solana"
      ? ["solana"]
      : ["base", "optimism", "arbitrum", "ethereum"];
  }

  public filterWithdrawalOptions(
    options: WithdrawalOption[],
    intent: IntentRequest,
    addressKind: AddressKind,
  ): WithdrawalOption[] {
    const compatibleChains = new Set(this.resolveCompatibleChains(intent, addressKind));
    return options.filter(
      (option) => option.canWithdraw && compatibleChains.has(option.chain) && option.chainKind === addressKind,
    );
  }

  public assertAddressWhitelisted(address: string, chain: SupportedChain): void {
    const normalized = address.toLowerCase();
    const chainScoped = `${chain}:${normalized}`;
    if (this.config.allowedAddresses.has(chainScoped) || this.config.allowedAddresses.has(normalized)) {
      return;
    }
    throw new RiskError("Destination address is not in the configured withdrawal whitelist.", {
      address,
      chain,
    });
  }

  public assertPriceDriftWithinThreshold(previousPrice: string, nextPrice: string): void {
    const prev = Number(previousPrice);
    const next = Number(nextPrice);
    if (!Number.isFinite(prev) || !Number.isFinite(next) || prev <= 0 || next <= 0) {
      return;
    }
    const bps = (Math.abs(next - prev) / prev) * 10_000;
    if (bps > this.config.priceDriftBps) {
      throw new RiskError("Market moved beyond the configured drift threshold; re-confirmation is required.", {
        previousPrice,
        nextPrice,
        priceDriftBps: bps,
        thresholdBps: this.config.priceDriftBps,
      });
    }
  }

  private isChainCompatible(chain: SupportedChain, addressKind: AddressKind): boolean {
    return addressKind === "solana" ? chain === "solana" : evmChains.has(chain);
  }
}
