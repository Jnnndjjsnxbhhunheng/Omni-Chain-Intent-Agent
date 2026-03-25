import type { AtkAdapter, NativeOkxAdapter } from "../adapters/interfaces.js";
import type {
  ExecuteToolInput,
  ExecutionSession,
  IntentRequest,
  PlanToolInput,
  RoutePlan,
  StatusToolInput,
  StepStatus,
} from "../types/domain.js";
import { IntentRequestSchema } from "../types/domain.js";
import { ExecutionError, NotFoundError, RiskError, ValidationError } from "../utils/errors.js";
import { newId } from "../utils/id.js";
import type { SessionRepository } from "../persistence/session-repository.js";
import { RoutePlanner } from "./planner.js";
import { IntentParser } from "./parser.js";
import { RiskPolicyEngine } from "./risk.js";

export class IntentOrchestrator {
  public constructor(
    private readonly parser: IntentParser,
    private readonly planner: RoutePlanner,
    private readonly atk: AtkAdapter,
    private readonly nativeOkx: NativeOkxAdapter,
    private readonly riskPolicy: RiskPolicyEngine,
    private readonly sessions: SessionRepository,
  ) {}

  public async plan(input: PlanToolInput): Promise<ExecutionSession> {
    const intent = this.resolveIntent(input);
    const { candidatePlans, selectedPlan } = await this.planner.buildPlans(intent);
    const now = new Date().toISOString();
    const session: ExecutionSession = {
      sessionId: newId("session"),
      intent,
      candidatePlans,
      selectedPlan,
      stepStatus: selectedPlan.executionSteps.map((step) => ({
        stepId: step.stepId,
        type: step.type,
        status: "waiting",
        message: "Waiting for user confirmation.",
      })),
      okxOrderIds: [],
      terminalState: "awaiting_confirmation",
      userVisibleTimeline: [
        {
          at: now,
          level: "info",
          message: `Generated ${candidatePlans.length} candidate route(s); awaiting confirmation.`,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.save(session);
    return session;
  }

  public async execute(input: ExecuteToolInput): Promise<ExecutionSession> {
    if (!input.confirm) {
      throw new ValidationError("Execution requires an explicit confirmation flag.");
    }

    const session = this.mustGetSession(input.sessionId);
    const selectedPlan = this.resolvePlan(session, input.planId);

    if (selectedPlan.riskFlags.includes("PRIVATE_WALLET_API_WITHDRAWAL_UNSUPPORTED")) {
      throw new RiskError(
        "OKX currently does not support API withdrawals to private wallets. Planning is allowed, but execution is blocked.",
      );
    }

    this.riskPolicy.assertAddressWhitelisted(session.intent.destinationAddress, selectedPlan.withdrawChain);
    const refreshedPlan = await this.refreshPlan(session.intent, selectedPlan);

    const sessionToRun: ExecutionSession = {
      ...session,
      selectedPlan: refreshedPlan,
      stepStatus: refreshedPlan.executionSteps.map((step) => ({
        stepId: step.stepId,
        type: step.type,
        status: "pending",
        message: "Pending execution.",
      })),
      terminalState: "executing",
      updatedAt: new Date().toISOString(),
      userVisibleTimeline: [
        ...session.userVisibleTimeline,
        {
          at: new Date().toISOString(),
          level: "info",
          message: `Confirmed ${refreshedPlan.tradeVenue} route on ${refreshedPlan.withdrawChain}; execution started.`,
        },
      ],
    };
    this.sessions.update(sessionToRun);

    try {
      await this.runTransfers(sessionToRun, refreshedPlan.preTransfers);
      const tradeAmount = await this.runTrade(sessionToRun, refreshedPlan);
      await this.runTransfers(sessionToRun, refreshedPlan.postTransfers, tradeAmount);
      await this.runWithdrawal(sessionToRun, refreshedPlan, tradeAmount);
      return this.refreshStatus({ sessionId: sessionToRun.sessionId, refresh: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown execution error";
      const failed = this.appendTimeline({
        ...sessionToRun,
        terminalState: "failed",
        failureReason: message,
        updatedAt: new Date().toISOString(),
      }, "error", message);

      try {
        failed.artifacts = {
          ...(failed.artifacts ?? {}),
          balancesAfterFailure: await Promise.all([
            this.atk.getTradingBalances([session.intent.sourceAsset, session.intent.targetAsset]),
            this.atk.getFundingBalances([session.intent.sourceAsset, session.intent.targetAsset]),
          ]),
        };
      } catch {
        // Keep original failure if balance introspection also fails.
      }

      this.sessions.update(failed);
      throw error;
    }
  }

  public async refreshStatus(input: StatusToolInput): Promise<ExecutionSession> {
    const session = this.mustGetSession(input.sessionId);
    if (!input.refresh || !session.withdrawalId || session.terminalState === "completed" || session.terminalState === "failed") {
      return session;
    }

    const withdrawal = await this.nativeOkx.getWithdrawalStatus(session.withdrawalId);
    const mappedState = this.mapWithdrawalState(withdrawal.state);
    const updated = this.appendTimeline({
      ...session,
      updatedAt: new Date().toISOString(),
      terminalState: mappedState === "completed" ? "completed" : mappedState === "failed" ? "failed" : "executing",
      failureReason: mappedState === "failed" ? `Withdrawal failed with state ${withdrawal.state}` : session.failureReason,
      artifacts: {
        ...(session.artifacts ?? {}),
        withdrawalStatus: withdrawal.raw,
      },
      stepStatus: session.stepStatus.map((step, index, steps) => (
        index === steps.length - 1
          ? {
              ...step,
              status: mappedState === "completed" ? "completed" : mappedState === "failed" ? "failed" : "pending",
              message: `Withdrawal status: ${withdrawal.state}`,
              completedAt: mappedState !== "pending" ? new Date().toISOString() : step.completedAt,
            }
          : step
      )),
    }, "info", `Withdrawal ${withdrawal.withdrawalId} status: ${withdrawal.state}`);

    this.sessions.update(updated);
    return updated;
  }

  private resolveIntent(input: PlanToolInput): IntentRequest {
    if (input.prompt) {
      return this.parser.parse(input.prompt, input.intent ?? {});
    }
    const parsed = IntentRequestSchema.safeParse(input.intent);
    if (!parsed.success) {
      throw new ValidationError("A full intent object is required when no prompt is provided.", {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  private async refreshPlan(intent: IntentRequest, selectedPlan: RoutePlan): Promise<RoutePlan> {
    const { candidatePlans } = await this.planner.buildPlans(intent);
    const match = candidatePlans.find((plan) =>
      plan.tradeVenue === selectedPlan.tradeVenue && plan.routeType === selectedPlan.routeType && plan.withdrawChain === selectedPlan.withdrawChain,
    );
    if (!match) {
      throw new RiskError("Previously selected route is no longer available; re-planning is required.");
    }
    const previousPrice = String(selectedPlan.metadata.referencePrice ?? "0");
    const nextPrice = String(match.metadata.referencePrice ?? previousPrice);
    this.riskPolicy.assertPriceDriftWithinThreshold(previousPrice, nextPrice);
    return match;
  }

  private async runTransfers(
    session: ExecutionSession,
    transfers: RoutePlan["preTransfers"] | RoutePlan["postTransfers"],
    overrideAmount?: string,
  ): Promise<void> {
    for (const transfer of transfers) {
      const step = this.nextPendingStep(session, "transfer");
      this.markStep(session, step.stepId, "pending", `Transfering ${transfer.asset}.`);
      const result = await this.atk.transfer({
        asset: transfer.asset,
        amount: overrideAmount ?? transfer.amount,
        from: transfer.from,
        to: transfer.to,
      });
      this.markStep(
        session,
        step.stepId,
        "completed",
        `Transferred ${overrideAmount ?? transfer.amount} ${transfer.asset}.`,
        result.transferId,
      );
      this.sessions.update(this.touch(session));
    }
  }

  private async runTrade(session: ExecutionSession, plan: RoutePlan): Promise<string> {
    const step = this.nextPendingStep(session, "trade");
    this.markStep(session, step.stepId, "pending", `Executing ${plan.tradeVenue}.`);
    this.sessions.update(this.touch(session));

    if (plan.tradeVenue === "ATK_SPOT") {
      const request = plan.metadata.spotOrderRequest as {
        instId: string;
        side: "buy" | "sell";
        ordType: "market";
        sz: string;
        tgtCcy?: "base_ccy" | "quote_ccy";
      };
      const trade = await this.atk.placeSpotOrder(request);
      session.okxOrderIds.push(trade.orderId);
      const amount = trade.filledTargetAmount ?? String(plan.metadata.netBeforeWithdrawal ?? "0");
      this.markStep(session, step.stepId, "completed", `Spot order ${trade.orderId} placed.`, trade.orderId);
      this.sessions.update(this.touch(session));
      return amount;
    }

    const request = plan.metadata.convertOrderRequest as {
      quoteId: string;
      fromAsset: string;
      toAsset: string;
      amount: string;
    };
    const trade = await this.nativeOkx.placeConvertOrder(request);
    session.okxOrderIds.push(trade.orderId);
    const amount = trade.filledTargetAmount ?? String(plan.metadata.netBeforeWithdrawal ?? "0");
    this.markStep(session, step.stepId, "completed", `Convert order ${trade.orderId} placed.`, trade.orderId);
    this.sessions.update(this.touch(session));
    return amount;
  }

  private async runWithdrawal(session: ExecutionSession, plan: RoutePlan, tradeAmount: string): Promise<void> {
    const step = this.nextPendingStep(session, "withdraw");
    this.markStep(session, step.stepId, "pending", `Submitting withdrawal on ${plan.withdrawChain}.`);
    this.sessions.update(this.touch(session));

    const withdrawalOption = plan.metadata.withdrawalOption as { chain?: string };
    const result = await this.nativeOkx.submitWithdrawal({
      asset: session.intent.targetAsset,
      amount: tradeAmount,
      address: session.intent.destinationAddress,
      chain: withdrawalOption.chain ?? plan.withdrawChain,
    });
    session.withdrawalId = result.withdrawalId;
    this.markStep(session, step.stepId, "pending", `Withdrawal submitted as ${result.withdrawalId}.`, result.withdrawalId);
    this.sessions.update(this.touch(session));
  }

  private resolvePlan(session: ExecutionSession, planId?: string): RoutePlan {
    if (!planId) {
      if (!session.selectedPlan) {
        throw new ValidationError("No selected plan is attached to this session.");
      }
      return session.selectedPlan;
    }
    const plan = session.candidatePlans.find((candidate) => candidate.planId === planId);
    if (!plan) {
      throw new ValidationError(`Plan ${planId} does not exist on session ${session.sessionId}.`);
    }
    return plan;
  }

  private mustGetSession(sessionId: string): ExecutionSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new NotFoundError(`Session ${sessionId} was not found.`);
    }
    return session;
  }

  private nextPendingStep(session: ExecutionSession, type: StepStatus["type"]): StepStatus {
    const step = session.stepStatus.find((entry) => entry.type === type && entry.status !== "completed" && entry.status !== "skipped");
    if (!step) {
      throw new ExecutionError(`No pending ${type} step exists for session ${session.sessionId}.`);
    }
    return step;
  }

  private markStep(
    session: ExecutionSession,
    stepId: string,
    status: StepStatus["status"],
    message: string,
    refId?: string,
  ): void {
    session.stepStatus = session.stepStatus.map((step) => (
      step.stepId === stepId
        ? {
            ...step,
            status,
            message,
            refId: refId ?? step.refId,
            startedAt: step.startedAt ?? new Date().toISOString(),
            completedAt: status === "completed" ? new Date().toISOString() : step.completedAt,
          }
        : step
    ));
  }

  private touch(session: ExecutionSession): ExecutionSession {
    session.updatedAt = new Date().toISOString();
    return session;
  }

  private appendTimeline(
    session: ExecutionSession,
    level: "info" | "warning" | "error",
    message: string,
  ): ExecutionSession {
    return {
      ...session,
      userVisibleTimeline: [
        ...session.userVisibleTimeline,
        {
          at: new Date().toISOString(),
          level,
          message,
        },
      ],
    };
  }

  private mapWithdrawalState(state: string): "pending" | "completed" | "failed" {
    const normalized = state.toLowerCase();
    if (["2", "completed", "success", "successful"].includes(normalized)) {
      return "completed";
    }
    if (["-1", "-2", "failed", "canceled", "cancelled"].includes(normalized)) {
      return "failed";
    }
    return "pending";
  }
}
