import { existsSync } from "node:fs";

import { supportedChains, type SupportedChain } from "../types/domain.js";

export interface AppConfig {
  databasePath: string;
  okxApiBaseUrl: string;
  okxApiKey?: string;
  okxSecretKey?: string;
  okxPassphrase?: string;
  okxSimulated: boolean;
  atkCommand: string;
  atkArgs: string[];
  atkCwd?: string;
  priceDriftBps: number;
  allowedAddresses: Set<string>;
  defaultChains: SupportedChain[];
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (!value) return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function parseList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseArgs(value: string | undefined): string[] {
  if (!value) return [];

  const trimmed = value.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
        return parsed;
      }
    } catch {
      // Fall through to shell-like parsing.
    }
  }

  const matches = trimmed.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  return matches.map((token) => token.replace(/^["']|["']$/g, ""));
}

function resolveDefaultAtkCommand(): string {
  const localBinary = "./node_modules/.bin/okx-trade-mcp";
  return existsSync(localBinary) ? localBinary : "okx-trade-mcp";
}

export function loadConfig(env = process.env): AppConfig {
  const defaultChains = parseList(env.DEFAULT_CHAINS)
    .map((chain) => chain.toLowerCase())
    .filter((chain): chain is SupportedChain => supportedChains.includes(chain as SupportedChain));

  return {
    databasePath: env.DATABASE_PATH ?? "./data/omni_chain_agent.sqlite",
    okxApiBaseUrl: env.OKX_API_BASE_URL ?? "https://www.okx.com",
    okxApiKey: env.OKX_API_KEY,
    okxSecretKey: env.OKX_SECRET_KEY,
    okxPassphrase: env.OKX_PASSPHRASE,
    okxSimulated: parseBoolean(env.OKX_SIMULATED, false),
    atkCommand: env.ATK_COMMAND ?? resolveDefaultAtkCommand(),
    atkArgs: parseArgs(env.ATK_ARGS),
    atkCwd: env.ATK_CWD,
    priceDriftBps: Number(env.PRICE_DRIFT_BPS ?? "50"),
    allowedAddresses: new Set(
      parseList(env.ALLOWED_WITHDRAWAL_ADDRESSES).map((item) => item.toLowerCase()),
    ),
    defaultChains: defaultChains.length > 0 ? defaultChains : [...supportedChains],
  };
}
