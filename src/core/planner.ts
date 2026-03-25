import type { AtkAdapter, NativeOkxAdapter, PlaceConvertOrderRequest, PlaceSpotOrderRequest } from "../adapters/interfaces.js";
import type {
  AddressKind,
  BalanceSnapshot,
  IntentRequest,
  PlanStep,
  RoutePlan,
  SpotInstrument,
  SupportedChain,
  WithdrawalOption,
} from "../types/domain.js";
import { d, stringify, sum } from "../utils/decimal.js";
import { ValidationError } from "../utils/errors.js";
import { newId } from "../utils/id.js";
import { RiskPolicyEngine } from "./risk.js";

interface PlanComputationContext {
  intent: IntentRequest;
  addressKind: AddressKind;
  balances: BalanceSnapshot[];
  feeRate: string;
  withdrawalOptions: WithdrawalOption[];
  preTransfers: RoutePlan["preTransfers"];
}

export class RoutePlanner {
  public constructor(
    private readonly atk: AtkAdapter,
    private readonly nativeOkx: NativeOkxAdapter,
    private readonly riskPolicy: RiskPolicyEngine,
  ) {}

  public async buildPlans(intent: IntentRequest): Promise<{
    candidatePlans: RoutePlan[];
    selectedPlan: RoutePlan;
    addressKind: AddressKind;
  }> {
    const addressValidation = this.riskPolicy.validateAddress(intent.destinationAddress);
    const [tradingBalances, fundingBalances, feeRate, withdrawalOptions, instruments] = await Promise.all([
      this.atk.getTradingBalances([intent.sourceAsset, intent.targetAsset]),
      this.atk.getFundingBalances([intent.sourceAsset, intent.targetAsset]),
      this.atk.getFeeRate("SPOT"),
      this.nativeOkx.getWithdrawalOptions(intent.targetAsset),
      this.atk.getSpotInstruments(),
    ]);

    const balances = [...tradingBalances, ...fundingBalances];
    const preTransfers = this.computePreTransfers(balances, intent.sourceAsset, intent.sourceAmount);
    const filteredWithdrawals = this.riskPolicy.filterWithdrawalOptions(
      withdrawalOptions,
      intent,
      addressValidation.kind,
    );
    if (filteredWithdrawals.length === 0) {
      throw new ValidationError("No compatible withdrawal network is available for the requested intent.", {
        asset: intent.targetAsset,
        preferredChain: intent.preferredChain,
        addressKind: addressValidation.kind,
      });
    }

    const context: PlanComputationContext = {
      intent,
      addressKind: addressValidation.kind,
      balances,
      feeRate: feeRate.taker,
      withdrawalOptions: filteredWithdrawals,
      preTransfers,
    };

    const candidatePlans: RoutePlan[] = [];
    const spotPlans = await this.buildSpotPlans(context, instruments);
    candidatePlans.push(...spotPlans);

    const convertPlans = await this.buildConvertPlans(context);
    candidatePlans.push(...convertPlans);

    if (candidatePlans.length === 0) {
      throw new ValidationError("No executable route could be generated for the requested asset pair.", {
        sourceAsset: intent.sourceAsset,
        targetAsset: intent.targetAsset,
      });
    }

    const ranked = this.rankPlans(candidatePlans, intent.objective);
    return {
      candidatePlans: ranked,
      selectedPlan: ranked[0],
      addressKind: addressValidation.kind,
    };
  }

  private computePreTransfers(
    balances: BalanceSnapshot[],
    sourceAsset: string,
    requiredAmount: string,
  ): RoutePlan["preTransfers"] {
    const trading = this.balanceOf(balances, sourceAsset, "trading");
    const funding = this.balanceOf(balances, sourceAsset, "funding");
    const needed = d(requiredAmount);

    if (trading.plus(funding).lt(needed)) {
      throw new ValidationError("Insufficient source asset balance across trading and funding accounts.", {
        sourceAsset,
        requiredAmount,
        tradingAvailable: trading.toString(),
        fundingAvailable: funding.toString(),
      });
    }

    if (trading.gte(needed)) {
      return [];
    }

    const deficit = needed.minus(trading);
    return [
      {
        from: "funding",
        to: "trading",
        asset: sourceAsset,
        amount: stringify(deficit),
        reason: "Move funds into the trading account before conversion.",
      },
    ];
  }

  private async buildSpotPlans(
    context: PlanComputationContext,
    instruments: SpotInstrument[],
  ): Promise<RoutePlan[]> {
    const trade = this.resolveSpotInstrument(instruments, context.intent.sourceAsset, context.intent.targetAsset);
    if (!trade) {
      return [];
    }

    const [ticker, orderbook] = await Promise.all([
      this.atk.getTicker(trade.instrument.instId),
      this.atk.getOrderbook(trade.instrument.instId, 5),
    ]);

    const referencePrice = trade.side === "buy"
      ? orderbook.asks[0]?.price ?? ticker.ask ?? ticker.last
      : orderbook.bids[0]?.price ?? ticker.bid ?? ticker.last;

    const sourceAmount = d(context.intent.sourceAmount);
    const grossTargetAmount = trade.side === "buy"
      ? sourceAmount.div(referencePrice)
      : sourceAmount.mul(referencePrice);
    const tradingFee = grossTargetAmount.mul(context.feeRate);
    const postTradeAmount = grossTargetAmount.minus(tradingFee);

    return context.withdrawalOptions.map((option) =>
      this.createRoutePlan({
        routeType: "spot_withdraw",
        tradeVenue: "ATK_SPOT",
        grossTargetAmount: stringify(grossTargetAmount),
        tradingFee: stringify(tradingFee),
        netBeforeWithdrawal: stringify(postTradeAmount),
        referencePrice,
        withdrawal: option,
        preTransfers: context.preTransfers,
        postTransfers: [
          {
            from: "trading",
            to: "funding",
            asset: context.intent.targetAsset,
            amount: stringify(postTradeAmount),
            reason: "Move filled target asset back to funding before withdrawal.",
          },
        ],
        metadata: {
          instrumentId: trade.instrument.instId,
          side: trade.side,
          ticker: ticker.raw,
          orderbook: orderbook.raw,
          spotOrderRequest: this.toSpotOrderRequest(context.intent, trade.instrument, trade.side),
        },
        riskFlags: this.resolveRiskFlags(context.intent),
      }),
    );
  }

  private async buildConvertPlans(context: PlanComputationContext): Promise<RoutePlan[]> {
    const quote = await this.nativeOkx.estimateConvertQuote({
      fromAsset: context.intent.sourceAsset,
      toAsset: context.intent.targetAsset,
      amount: context.intent.sourceAmount,
    });

    const grossTargetAmount = d(quote.toAmount);
    const tradingFee = d(0);
    const postTradeAmount = grossTargetAmount.minus(tradingFee);

    return context.withdrawalOptions.map((option) =>
      this.createRoutePlan({
        routeType: "convert_withdraw",
        tradeVenue: "OKX_CONVERT",
        grossTargetAmount: stringify(grossTargetAmount),
        tradingFee: stringify(tradingFee),
        netBeforeWithdrawal: stringify(postTradeAmount),
        referencePrice: quote.price ?? "0",
        withdrawal: option,
        preTransfers: context.preTransfers,
        postTransfers: [
          {
            from: "trading",
            to: "funding",
            asset: context.intent.targetAsset,
            amount: stringify(postTradeAmount),
            reason: "Move converted funds to funding before withdrawal.",
          },
        ],
        metadata: {
          quoteId: quote.quoteId,
          validUntil: quote.validUntil,
          convertOrderRequest: <PlaceConvertOrderRequest>{
            quoteId: quote.quoteId,
            fromAsset: context.intent.sourceAsset,
            toAsset: context.intent.targetAsset,
            amount: context.intent.sourceAmount,
          },
          convertQuote: quote.raw,
        },
        riskFlags: this.resolveRiskFlags(context.intent),
      }),
    );
  }

  private createRoutePlan(input: {
    routeType: RoutePlan["routeType"];
    tradeVenue: RoutePlan["tradeVenue"];
    grossTargetAmount: string;
    tradingFee: string;
    netBeforeWithdrawal: string;
    referencePrice: string;
    withdrawal: WithdrawalOption;
    preTransfers: RoutePlan["preTransfers"];
    postTransfers: RoutePlan["postTransfers"];
    metadata: Record<string, unknown>;
    riskFlags: string[];
  }): RoutePlan {
    const withdrawalFee = d(input.withdrawal.feeAmount);
    const receive = d(input.netBeforeWithdrawal).minus(withdrawalFee);
    if (receive.lte(0)) {
      throw new ValidationError("Withdrawal fee exceeds the estimated receive amount.", {
        chain: input.withdrawal.chain,
        withdrawalFee: input.withdrawal.feeAmount,
        netBeforeWithdrawal: input.netBeforeWithdrawal,
      });
    }

    const totalFee = sum([input.tradingFee, input.withdrawal.feeAmount]);
    const executionSteps = this.buildExecutionSteps(
      input.routeType,
      input.tradeVenue,
      input.withdrawal.chain,
      input.preTransfers,
      input.postTransfers,
    );

    return {
      planId: newId("plan"),
      routeType: input.routeType,
      tradeVenue: input.tradeVenue,
      preTransfers: input.preTransfers,
      postTransfers: input.postTransfers,
      withdrawChain: input.withdrawal.chain,
      estimatedReceiveAmount: stringify(receive),
      estimatedFees: {
        tradingFee: input.tradingFee,
        withdrawalFee: input.withdrawal.feeAmount,
        totalFee: stringify(totalFee),
        feeAsset: input.withdrawal.feeAsset,
      },
      estimatedDurationSeconds: input.withdrawal.estimatedDurationSeconds + executionSteps.length * 15,
      riskFlags: input.riskFlags,
      executionSteps,
      rankingScore: "0",
      metadata: {
        ...input.metadata,
        referencePrice: input.referencePrice,
        grossTargetAmount: input.grossTargetAmount,
        netBeforeWithdrawal: input.netBeforeWithdrawal,
        withdrawalOption: input.withdrawal.raw,
      },
    };
  }

  private resolveRiskFlags(intent: IntentRequest): string[] {
    const wallet = intent.destinationWalletType?.toLowerCase();
    if (wallet && ["phantom", "metamask", "backpack", "private wallet"].includes(wallet)) {
      return ["PRIVATE_WALLET_API_WITHDRAWAL_UNSUPPORTED"];
    }
    return [];
  }

  private buildExecutionSteps(
    routeType: RoutePlan["routeType"],
    tradeVenue: RoutePlan["tradeVenue"],
    withdrawChain: SupportedChain,
    preTransfers: RoutePlan["preTransfers"],
    postTransfers: RoutePlan["postTransfers"],
  ): PlanStep[] {
    const steps: PlanStep[] = [];
    for (const transfer of preTransfers) {
      steps.push({
        stepId: newId("step"),
        type: "transfer",
        description: `${transfer.asset}: ${transfer.from} -> ${transfer.to}`,
        status: "pending",
      });
    }
    steps.push({
      stepId: newId("step"),
      type: "trade",
      description: `${tradeVenue} ${routeType === "spot_withdraw" ? "spot trade" : "convert trade"}`,
      status: "pending",
    });
    for (const transfer of postTransfers) {
      steps.push({
        stepId: newId("step"),
        type: "transfer",
        description: `${transfer.asset}: ${transfer.from} -> ${transfer.to}`,
        status: "pending",
      });
    }
    steps.push({
      stepId: newId("step"),
      type: "withdraw",
      description: `Withdraw on ${withdrawChain}`,
      status: "pending",
    });
    return steps;
  }

  private resolveSpotInstrument(
    instruments: SpotInstrument[],
    sourceAsset: string,
    targetAsset: string,
  ): { instrument: SpotInstrument; side: "buy" | "sell" } | undefined {
    const buyInstrument = instruments.find(
      (instrument) => instrument.baseAsset === targetAsset && instrument.quoteAsset === sourceAsset,
    );
    if (buyInstrument) {
      return { instrument: buyInstrument, side: "buy" };
    }

    const sellInstrument = instruments.find(
      (instrument) => instrument.baseAsset === sourceAsset && instrument.quoteAsset === targetAsset,
    );
    if (sellInstrument) {
      return { instrument: sellInstrument, side: "sell" };
    }
    return undefined;
  }

  private toSpotOrderRequest(
    intent: IntentRequest,
    instrument: SpotInstrument,
    side: "buy" | "sell",
  ): PlaceSpotOrderRequest {
    if (side === "buy") {
      return {
        instId: instrument.instId,
        side,
        ordType: "market",
        sz: intent.sourceAmount,
        tgtCcy: "quote_ccy",
      };
    }

    return {
      instId: instrument.instId,
      side,
      ordType: "market",
      sz: intent.sourceAmount,
    };
  }

  private rankPlans(plans: RoutePlan[], objective: IntentRequest["objective"]): RoutePlan[] {
    const ranked = [...plans];
    ranked.sort((left, right) => this.comparePlans(left, right, objective));
    return ranked.map((plan, index) => ({
      ...plan,
      rankingScore: String(ranked.length - index),
    }));
  }

  private comparePlans(
    left: RoutePlan,
    right: RoutePlan,
    objective: IntentRequest["objective"],
  ): number {
    const leftReceive = d(left.estimatedReceiveAmount);
    const rightReceive = d(right.estimatedReceiveAmount);
    const leftFee = d(left.estimatedFees.totalFee);
    const rightFee = d(right.estimatedFees.totalFee);
    const leftSteps = left.executionSteps.length;
    const rightSteps = right.executionSteps.length;

    if (objective === "best_value") {
      if (!leftReceive.eq(rightReceive)) return rightReceive.comparedTo(leftReceive);
      if (leftSteps !== rightSteps) return leftSteps - rightSteps;
      return left.estimatedDurationSeconds - right.estimatedDurationSeconds;
    }

    if (objective === "lowest_fee") {
      if (!leftFee.eq(rightFee)) return leftFee.comparedTo(rightFee);
      const deltaRatio = leftReceive.minus(rightReceive).abs().div(rightReceive).toNumber();
      if (deltaRatio <= 0.001 && leftSteps !== rightSteps) return leftSteps - rightSteps;
      return rightReceive.comparedTo(leftReceive);
    }

    if (left.estimatedDurationSeconds !== right.estimatedDurationSeconds) {
      return left.estimatedDurationSeconds - right.estimatedDurationSeconds;
    }
    if (leftSteps !== rightSteps) {
      return leftSteps - rightSteps;
    }
    return rightReceive.comparedTo(leftReceive);
  }

  private balanceOf(
    balances: BalanceSnapshot[],
    asset: string,
    account: BalanceSnapshot["account"],
  ) {
    return sum(
      balances
        .filter((balance) => balance.asset === asset && balance.account === account)
        .map((balance) => balance.available),
    );
  }
}
