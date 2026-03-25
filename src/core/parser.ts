import { IntentRequestSchema, type IntentRequest, type Objective, type SupportedChain } from "../types/domain.js";
import { ValidationError } from "../utils/errors.js";

const chainHints: Record<string, SupportedChain> = {
  base: "base",
  optimism: "optimism",
  arbitrum: "arbitrum",
  ethereum: "ethereum",
  mainnet: "ethereum",
  solana: "solana",
};

function normalizeObjective(prompt: string): Objective {
  if (/手续费最低|lowest fee|cheapest/i.test(prompt)) {
    return "lowest_fee";
  }
  if (/最快|fastest|quickest/i.test(prompt)) {
    return "fastest";
  }
  return "best_value";
}

function extractChain(prompt: string): SupportedChain | undefined {
  const lower = prompt.toLowerCase();
  for (const [hint, chain] of Object.entries(chainHints)) {
    if (lower.includes(hint)) {
      return chain;
    }
  }
  return undefined;
}

function extractWalletType(prompt: string): string | undefined {
  const match = prompt.match(/\b(Phantom|MetaMask|OKX Wallet|Backpack)\b/i);
  return match?.[1];
}

function extractAddress(prompt: string): string | undefined {
  const evm = prompt.match(/\b0x[a-fA-F0-9]{40}\b/);
  if (evm) return evm[0];

  const solana = prompt.match(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/);
  return solana?.[0];
}

function extractAmountAndSourceAsset(prompt: string): { amount?: string; asset?: string } {
  const amountMatch = prompt.match(/(?:把我的|我有|with|swap|convert)?\s*(\d+(?:\.\d+)?)\s*([A-Za-z]{2,10})/i);
  return {
    amount: amountMatch?.[1],
    asset: amountMatch?.[2]?.toUpperCase(),
  };
}

function extractTargetAsset(prompt: string): string | undefined {
  const patterns = [
    /换成(?:最划算的|手续费最低的|最快的)?\s*([A-Za-z]{2,10})/i,
    /convert(?:ing)?\s+.*?\s+to\s+([A-Za-z]{2,10})/i,
    /swap(?:ping)?\s+.*?\s+to\s+([A-Za-z]{2,10})/i,
  ];
  for (const pattern of patterns) {
    const match = prompt.match(pattern);
    if (match?.[1]) {
      return match[1].toUpperCase();
    }
  }
  return undefined;
}

export class IntentParser {
  public parse(prompt: string, overrides: Partial<IntentRequest> = {}): IntentRequest {
    const source = extractAmountAndSourceAsset(prompt);
    const intent: Partial<IntentRequest> = {
      sourceAsset: source.asset,
      sourceAmount: source.amount,
      targetAsset: extractTargetAsset(prompt),
      destinationAddress: extractAddress(prompt),
      destinationWalletType: extractWalletType(prompt),
      preferredChain: extractChain(prompt),
      objective: normalizeObjective(prompt),
      executionMode: "preview_confirm",
      rawPrompt: prompt,
      ...overrides,
    };

    const result = IntentRequestSchema.safeParse(intent);
    if (!result.success) {
      throw new ValidationError("Could not fully parse the user intent.", {
        issues: result.error.issues,
        partialIntent: intent,
      });
    }
    return result.data;
  }
}
