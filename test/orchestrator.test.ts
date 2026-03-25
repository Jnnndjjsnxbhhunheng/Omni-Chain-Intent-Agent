import test from "node:test";
import assert from "node:assert/strict";

import type {
  AtkAdapter,
  NativeOkxAdapter,
  PlaceConvertOrderRequest,
  PlaceSpotOrderRequest,
  PlaceWithdrawalRequest,
} from "../src/adapters/interfaces.js";
import { IntentOrchestrator } from "../src/core/orchestrator.js";
import { IntentParser } from "../src/core/parser.js";
import { RoutePlanner } from "../src/core/planner.js";
import { RiskPolicyEngine } from "../src/core/risk.js";
import type {
  BalanceSnapshot,
  ConvertQuote,
  ConvertTradeResult,
  ExecutionSession,
  FeeRate,
  IntentRequest,
  SpotInstrument,
  SpotOrderbook,
  SpotTicker,
  SpotTradeResult,
  WithdrawalOption,
  WithdrawalResult,
  WithdrawalStatus,
} from "../src/types/domain.js";
import type { AppConfig } from "../src/utils/env.js";
import { RiskError, ValidationError } from "../src/utils/errors.js";

class InMemorySessionRepository {
  private readonly store = new Map<string, ExecutionSession>();

  public save(session: ExecutionSession): void {
    this.store.set(session.sessionId, structuredClone(session));
  }

  public get(sessionId: string): ExecutionSession | undefined {
    const session = this.store.get(sessionId);
    return session ? structuredClone(session) : undefined;
  }

  public update(session: ExecutionSession): void {
    this.store.set(session.sessionId, structuredClone(session));
  }
}

class MockAtkAdapter implements AtkAdapter {
  public tradingBalances: BalanceSnapshot[] = [];
  public fundingBalances: BalanceSnapshot[] = [];
  public feeRate: FeeRate = { maker: "0.001", taker: "0.001", raw: {} };
  public spotInstruments: SpotInstrument[] = [];
  public tickers = new Map<string, SpotTicker>();
  public orderbooks = new Map<string, SpotOrderbook>();
  public spotTradeResult: SpotTradeResult = { orderId: "spot_1", filledTargetAmount: "1.99", raw: {} };
  public transferCalls: Array<{ asset: string; amount: string; from: string; to: string }> = [];
  public spotOrders: PlaceSpotOrderRequest[] = [];
  public failSpotOrder = false;

  public async getTradingBalances(): Promise<BalanceSnapshot[]> {
    return this.tradingBalances;
  }
  public async getFundingBalances(): Promise<BalanceSnapshot[]> {
    return this.fundingBalances;
  }
  public async transfer(params: { asset: string; amount: string; from: "trading" | "funding"; to: "trading" | "funding"; }): Promise<{ transferId?: string; raw: Record<string, unknown> }> {
    this.transferCalls.push(params);
    return { transferId: `tr_${this.transferCalls.length}`, raw: params };
  }
  public async getFeeRate(): Promise<FeeRate> {
    return this.feeRate;
  }
  public async getSpotInstruments(): Promise<SpotInstrument[]> {
    return this.spotInstruments;
  }
  public async getTicker(instId: string): Promise<SpotTicker> {
    return this.tickers.get(instId)!;
  }
  public async getOrderbook(instId: string): Promise<SpotOrderbook> {
    return this.orderbooks.get(instId)!;
  }
  public async placeSpotOrder(request: PlaceSpotOrderRequest): Promise<SpotTradeResult> {
    this.spotOrders.push(request);
    if (this.failSpotOrder) {
      throw new Error("spot order failed");
    }
    return this.spotTradeResult;
  }
}

class MockNativeOkxAdapter implements NativeOkxAdapter {
  public withdrawalOptions: WithdrawalOption[] = [];
  public convertQuote: ConvertQuote = {
    quoteId: "quote_1",
    fromAsset: "USDT",
    toAsset: "ETH",
    side: "buy",
    fromAmount: "5000",
    toAmount: "1.9",
    price: "2631.57",
    raw: {},
  };
  public convertTradeResult: ConvertTradeResult = { orderId: "convert_1", filledTargetAmount: "1.9", raw: {} };
  public withdrawalResult: WithdrawalResult = { withdrawalId: "wd_1", state: "pending", raw: {} };
  public withdrawalStatus: WithdrawalStatus = { withdrawalId: "wd_1", state: "1", raw: {} };
  public submitCalls: PlaceWithdrawalRequest[] = [];

  public async estimateConvertQuote(): Promise<ConvertQuote> {
    return this.convertQuote;
  }
  public async placeConvertOrder(request: PlaceConvertOrderRequest): Promise<ConvertTradeResult> {
    return { ...this.convertTradeResult, raw: request as unknown as Record<string, unknown> };
  }
  public async getWithdrawalOptions(): Promise<WithdrawalOption[]> {
    return this.withdrawalOptions;
  }
  public async submitWithdrawal(request: PlaceWithdrawalRequest): Promise<WithdrawalResult> {
    this.submitCalls.push(request);
    return this.withdrawalResult;
  }
  public async getWithdrawalStatus(): Promise<WithdrawalStatus> {
    return this.withdrawalStatus;
  }
}

function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    databasePath: ":memory:",
    okxApiBaseUrl: "https://www.okx.com",
    okxSimulated: true,
    atkCommand: "okx-trade-mcp",
    atkArgs: [],
    priceDriftBps: 50,
    allowedAddresses: new Set<string>(),
    defaultChains: ["ethereum", "optimism", "arbitrum", "base", "solana"],
    ...overrides,
  };
}

function buildSystem(config: AppConfig, atk: MockAtkAdapter, nativeOkx: MockNativeOkxAdapter) {
  const risk = new RiskPolicyEngine(config);
  const planner = new RoutePlanner(atk, nativeOkx, risk);
  return new IntentOrchestrator(
    new IntentParser(),
    planner,
    atk,
    nativeOkx,
    risk,
    new InMemorySessionRepository(),
  );
}

function baseWithdrawal(asset: string, chain: WithdrawalOption["chain"], kind: WithdrawalOption["chainKind"], feeAmount: string): WithdrawalOption {
  return {
    asset,
    chain,
    chainLabel: chain,
    chainKind: kind,
    feeAmount,
    feeAsset: asset,
    minWithdrawal: "0.001",
    canWithdraw: true,
    requiresTag: false,
    estimatedDurationSeconds: 120,
    raw: { chain },
  };
}

function basicSpotMarket(sourceAsset: string, targetAsset: string, ask: string, bid: string) {
  return {
    instrument: {
      instId: `${targetAsset}-${sourceAsset}`,
      baseAsset: targetAsset,
      quoteAsset: sourceAsset,
      raw: {},
    },
    ticker: {
      instId: `${targetAsset}-${sourceAsset}`,
      last: ask,
      ask,
      bid,
      raw: {},
    },
    orderbook: {
      instId: `${targetAsset}-${sourceAsset}`,
      asks: [{ price: ask, size: "100" }],
      bids: [{ price: bid, size: "100" }],
      raw: {},
    },
  };
}

test("plans Base-compatible routes and compares spot vs convert", async () => {
  const atk = new MockAtkAdapter();
  const nativeOkx = new MockNativeOkxAdapter();
  const market = basicSpotMarket("USDT", "ETH", "2500", "2490");
  atk.tradingBalances = [{ asset: "USDT", available: "5000", account: "trading" }];
  atk.spotInstruments = [market.instrument];
  atk.tickers.set(market.instrument.instId, market.ticker);
  atk.orderbooks.set(market.instrument.instId, market.orderbook);
  nativeOkx.withdrawalOptions = [
    baseWithdrawal("ETH", "base", "evm", "0.001"),
    baseWithdrawal("ETH", "ethereum", "evm", "0.005"),
  ];
  nativeOkx.convertQuote = { ...nativeOkx.convertQuote, toAmount: "1.985" };

  const orchestrator = buildSystem(
    makeConfig({ allowedAddresses: new Set(["base:0x1111111111111111111111111111111111111111"]) }),
    atk,
    nativeOkx,
  );

  const session = await orchestrator.plan({
    prompt: "我有 5000 USDT，帮我换成 ETH 并提到 0x1111111111111111111111111111111111111111 Base 链地址，要求手续费最低。",
  });

  assert.equal(session.selectedPlan?.withdrawChain, "base");
  assert.equal(new Set(session.candidatePlans.map((plan) => plan.tradeVenue)).size, 2);
  assert.ok(session.candidatePlans.every((plan) => ["base", "ethereum"].includes(plan.withdrawChain)));
});

test("Phantom + SOL intent only keeps Solana routes", async () => {
  const atk = new MockAtkAdapter();
  const nativeOkx = new MockNativeOkxAdapter();
  const market = basicSpotMarket("BTC", "SOL", "0.01", "0.0099");
  atk.tradingBalances = [{ asset: "BTC", available: "1", account: "trading" }];
  atk.spotInstruments = [market.instrument];
  atk.tickers.set(market.instrument.instId, market.ticker);
  atk.orderbooks.set(market.instrument.instId, market.orderbook);
  nativeOkx.withdrawalOptions = [
    baseWithdrawal("SOL", "solana", "solana", "0.01"),
    baseWithdrawal("SOL", "base", "evm", "0.02"),
  ];
  nativeOkx.convertQuote = {
    ...nativeOkx.convertQuote,
    fromAsset: "BTC",
    toAsset: "SOL",
    fromAmount: "1",
    toAmount: "99",
  };

  const orchestrator = buildSystem(makeConfig(), atk, nativeOkx);
  const session = await orchestrator.plan({
    prompt: "把我的 1 BTC 换成最划算的 SOL 并转到 Phantom 钱包 9xQeWvG816bUx9EPfEZSqXn5AZd9Gf1G3Aa2xYvF9k4x",
  });

  assert.equal(session.selectedPlan?.withdrawChain, "solana");
  assert.ok(session.candidatePlans.every((plan) => plan.withdrawChain === "solana"));
  assert.ok(session.selectedPlan?.riskFlags.includes("PRIVATE_WALLET_API_WITHDRAWAL_UNSUPPORTED"));
});

test("planning adds funding-to-trading transfer when source asset sits in funding", async () => {
  const atk = new MockAtkAdapter();
  const nativeOkx = new MockNativeOkxAdapter();
  const market = basicSpotMarket("USDT", "ETH", "2500", "2490");
  atk.tradingBalances = [{ asset: "USDT", available: "0", account: "trading" }];
  atk.fundingBalances = [{ asset: "USDT", available: "5000", account: "funding" }];
  atk.spotInstruments = [market.instrument];
  atk.tickers.set(market.instrument.instId, market.ticker);
  atk.orderbooks.set(market.instrument.instId, market.orderbook);
  nativeOkx.withdrawalOptions = [baseWithdrawal("ETH", "base", "evm", "0.001")];

  const orchestrator = buildSystem(makeConfig(), atk, nativeOkx);
  const session = await orchestrator.plan({
    intent: {
      sourceAsset: "USDT",
      sourceAmount: "5000",
      targetAsset: "ETH",
      destinationAddress: "0x1111111111111111111111111111111111111111",
      preferredChain: "base",
      objective: "lowest_fee",
      executionMode: "preview_confirm",
    } satisfies IntentRequest,
  });

  assert.equal(session.selectedPlan?.preTransfers.length, 1);
  assert.equal(session.selectedPlan?.preTransfers[0]?.from, "funding");
  assert.equal(session.selectedPlan?.postTransfers.length, 1);
  assert.equal(session.selectedPlan?.postTransfers[0]?.to, "funding");
});

test("execution blocks a non-whitelisted address", async () => {
  const atk = new MockAtkAdapter();
  const nativeOkx = new MockNativeOkxAdapter();
  const market = basicSpotMarket("USDT", "ETH", "2500", "2490");
  atk.tradingBalances = [{ asset: "USDT", available: "5000", account: "trading" }];
  atk.spotInstruments = [market.instrument];
  atk.tickers.set(market.instrument.instId, market.ticker);
  atk.orderbooks.set(market.instrument.instId, market.orderbook);
  nativeOkx.withdrawalOptions = [baseWithdrawal("ETH", "base", "evm", "0.001")];

  const orchestrator = buildSystem(makeConfig(), atk, nativeOkx);
  const session = await orchestrator.plan({
    intent: {
      sourceAsset: "USDT",
      sourceAmount: "5000",
      targetAsset: "ETH",
      destinationAddress: "0x1111111111111111111111111111111111111111",
      preferredChain: "base",
      objective: "lowest_fee",
      executionMode: "preview_confirm",
    },
  });

  await assert.rejects(
    () => orchestrator.execute({ sessionId: session.sessionId, confirm: true }),
    RiskError,
  );
});

test("execution requires re-confirmation when price drifts beyond threshold", async () => {
  const atk = new MockAtkAdapter();
  const nativeOkx = new MockNativeOkxAdapter();
  const market = basicSpotMarket("USDT", "ETH", "2500", "2490");
  atk.tradingBalances = [{ asset: "USDT", available: "5000", account: "trading" }];
  atk.spotInstruments = [market.instrument];
  atk.tickers.set(market.instrument.instId, market.ticker);
  atk.orderbooks.set(market.instrument.instId, market.orderbook);
  nativeOkx.withdrawalOptions = [baseWithdrawal("ETH", "base", "evm", "0.001")];
  nativeOkx.convertQuote = { ...nativeOkx.convertQuote, toAmount: "1.5" };

  const orchestrator = buildSystem(
    makeConfig({
      priceDriftBps: 10,
      allowedAddresses: new Set(["base:0x1111111111111111111111111111111111111111"]),
    }),
    atk,
    nativeOkx,
  );
  const session = await orchestrator.plan({
    intent: {
      sourceAsset: "USDT",
      sourceAmount: "5000",
      targetAsset: "ETH",
      destinationAddress: "0x1111111111111111111111111111111111111111",
      preferredChain: "base",
      objective: "best_value",
      executionMode: "preview_confirm",
    },
  });

  atk.orderbooks.set(market.instrument.instId, {
    ...market.orderbook,
    asks: [{ price: "2600", size: "100" }],
  });
  atk.tickers.set(market.instrument.instId, { ...market.ticker, ask: "2600", last: "2600" });

  await assert.rejects(
    () => orchestrator.execute({ sessionId: session.sessionId, confirm: true }),
    RiskError,
  );
});

test("spot trade failure stops execution before withdrawal", async () => {
  const atk = new MockAtkAdapter();
  const nativeOkx = new MockNativeOkxAdapter();
  const market = basicSpotMarket("USDT", "ETH", "2500", "2490");
  atk.tradingBalances = [{ asset: "USDT", available: "5000", account: "trading" }];
  atk.spotInstruments = [market.instrument];
  atk.tickers.set(market.instrument.instId, market.ticker);
  atk.orderbooks.set(market.instrument.instId, market.orderbook);
  atk.failSpotOrder = true;
  nativeOkx.withdrawalOptions = [baseWithdrawal("ETH", "base", "evm", "0.001")];
  nativeOkx.convertQuote = { ...nativeOkx.convertQuote, toAmount: "1.5" };

  const orchestrator = buildSystem(
    makeConfig({ allowedAddresses: new Set(["base:0x1111111111111111111111111111111111111111"]) }),
    atk,
    nativeOkx,
  );
  const session = await orchestrator.plan({
    intent: {
      sourceAsset: "USDT",
      sourceAmount: "5000",
      targetAsset: "ETH",
      destinationAddress: "0x1111111111111111111111111111111111111111",
      preferredChain: "base",
      objective: "best_value",
      executionMode: "preview_confirm",
    },
  });

  await assert.rejects(
    () => orchestrator.execute({ sessionId: session.sessionId, confirm: true }),
    /spot order failed/,
  );
  assert.equal(nativeOkx.submitCalls.length, 0);
});

test("status refresh keeps session executing while withdrawal is pending", async () => {
  const atk = new MockAtkAdapter();
  const nativeOkx = new MockNativeOkxAdapter();
  const market = basicSpotMarket("USDT", "ETH", "2500", "2490");
  atk.tradingBalances = [{ asset: "USDT", available: "5000", account: "trading" }];
  atk.spotInstruments = [market.instrument];
  atk.tickers.set(market.instrument.instId, market.ticker);
  atk.orderbooks.set(market.instrument.instId, market.orderbook);
  nativeOkx.withdrawalOptions = [baseWithdrawal("ETH", "base", "evm", "0.001")];
  nativeOkx.withdrawalStatus = { withdrawalId: "wd_1", state: "1", raw: {} };

  const orchestrator = buildSystem(
    makeConfig({ allowedAddresses: new Set(["base:0x1111111111111111111111111111111111111111"]) }),
    atk,
    nativeOkx,
  );
  const planned = await orchestrator.plan({
    intent: {
      sourceAsset: "USDT",
      sourceAmount: "5000",
      targetAsset: "ETH",
      destinationAddress: "0x1111111111111111111111111111111111111111",
      preferredChain: "base",
      objective: "lowest_fee",
      executionMode: "preview_confirm",
    },
  });

  const executed = await orchestrator.execute({ sessionId: planned.sessionId, confirm: true });
  assert.equal(executed.terminalState, "executing");
  assert.equal(executed.withdrawalId, "wd_1");
});

test("native adapter refuses convert requests without credentials", async () => {
  const { OkxNativeRestAdapter } = await import("../src/adapters/okx-rest-adapter.js");
  const adapter = new OkxNativeRestAdapter(makeConfig());

  await assert.rejects(
    () => adapter.estimateConvertQuote({ fromAsset: "USDT", toAsset: "ETH", amount: "1" }),
    ValidationError,
  );
});
