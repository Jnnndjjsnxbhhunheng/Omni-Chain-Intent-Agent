import { z } from "zod";

export const supportedChains = [
  "ethereum",
  "optimism",
  "arbitrum",
  "base",
  "solana",
] as const;

export const objectives = ["best_value", "lowest_fee", "fastest"] as const;
export const executionModes = ["preview_confirm"] as const;
export const routeTypes = ["spot_withdraw", "convert_withdraw"] as const;
export const tradeVenues = ["ATK_SPOT", "OKX_CONVERT"] as const;
export const addressKinds = ["evm", "solana"] as const;
export const sessionStates = [
  "planning",
  "awaiting_confirmation",
  "executing",
  "completed",
  "failed",
] as const;
export const stepStates = [
  "pending",
  "waiting",
  "completed",
  "failed",
  "skipped",
] as const;

export type SupportedChain = (typeof supportedChains)[number];
export type Objective = (typeof objectives)[number];
export type ExecutionMode = (typeof executionModes)[number];
export type RouteType = (typeof routeTypes)[number];
export type TradeVenue = (typeof tradeVenues)[number];
export type AddressKind = (typeof addressKinds)[number];
export type SessionState = (typeof sessionStates)[number];
export type StepState = (typeof stepStates)[number];

export const IntentRequestSchema = z.object({
  sourceAsset: z.string().min(2).max(20),
  sourceAmount: z.string().min(1),
  targetAsset: z.string().min(2).max(20),
  destinationAddress: z.string().min(8),
  destinationWalletType: z.string().min(2).max(64).optional(),
  preferredChain: z.enum(supportedChains).optional(),
  objective: z.enum(objectives).default("best_value"),
  executionMode: z.enum(executionModes).default("preview_confirm"),
  rawPrompt: z.string().min(1).optional(),
});

export type IntentRequest = z.infer<typeof IntentRequestSchema>;

export interface BalanceSnapshot {
  asset: string;
  available: string;
  account: "trading" | "funding";
}

export interface TransferAction {
  from: "trading" | "funding";
  to: "trading" | "funding";
  asset: string;
  amount: string;
  reason: string;
}

export interface EstimatedFees {
  tradingFee: string;
  withdrawalFee: string;
  totalFee: string;
  feeAsset: string;
}

export interface PlanStep {
  stepId: string;
  type: "transfer" | "trade" | "withdraw";
  description: string;
  status: StepState;
  metadata?: Record<string, unknown>;
}

export interface RoutePlan {
  planId: string;
  routeType: RouteType;
  tradeVenue: TradeVenue;
  preTransfers: TransferAction[];
  postTransfers: TransferAction[];
  withdrawChain: SupportedChain;
  estimatedReceiveAmount: string;
  estimatedFees: EstimatedFees;
  estimatedDurationSeconds: number;
  riskFlags: string[];
  executionSteps: PlanStep[];
  rankingScore: string;
  metadata: Record<string, unknown>;
}

export interface StepStatus {
  stepId: string;
  type: "transfer" | "trade" | "withdraw";
  status: StepState;
  message: string;
  startedAt?: string;
  completedAt?: string;
  refId?: string;
}

export interface TimelineEvent {
  at: string;
  level: "info" | "warning" | "error";
  message: string;
}

export interface ExecutionSession {
  sessionId: string;
  intent: IntentRequest;
  candidatePlans: RoutePlan[];
  selectedPlan?: RoutePlan;
  stepStatus: StepStatus[];
  okxOrderIds: string[];
  withdrawalId?: string;
  terminalState: SessionState;
  userVisibleTimeline: TimelineEvent[];
  createdAt: string;
  updatedAt: string;
  failureReason?: string;
  artifacts?: Record<string, unknown>;
}

export const PlanToolInputSchema = z.object({
  prompt: z.string().optional(),
  intent: IntentRequestSchema.partial().optional(),
});

export const ExecuteToolInputSchema = z.object({
  sessionId: z.string().min(1),
  planId: z.string().min(1).optional(),
  confirm: z.boolean().default(false),
});

export const StatusToolInputSchema = z.object({
  sessionId: z.string().min(1),
  refresh: z.boolean().default(true),
});

export type PlanToolInput = z.infer<typeof PlanToolInputSchema>;
export type ExecuteToolInput = z.infer<typeof ExecuteToolInputSchema>;
export type StatusToolInput = z.infer<typeof StatusToolInputSchema>;

export interface WithdrawalOption {
  asset: string;
  chain: SupportedChain;
  chainLabel: string;
  chainKind: AddressKind;
  feeAmount: string;
  feeAsset: string;
  minWithdrawal: string;
  maxWithdrawal?: string;
  canWithdraw: boolean;
  requiresTag: boolean;
  estimatedDurationSeconds: number;
  raw: Record<string, unknown>;
}

export interface ConvertQuote {
  quoteId: string;
  fromAsset: string;
  toAsset: string;
  side: "buy" | "sell";
  fromAmount: string;
  toAmount: string;
  price?: string;
  validUntil?: string;
  raw: Record<string, unknown>;
}

export interface SpotInstrument {
  instId: string;
  baseAsset: string;
  quoteAsset: string;
  tickSize?: string;
  lotSize?: string;
  raw: Record<string, unknown>;
}

export interface SpotTicker {
  instId: string;
  last: string;
  bid: string;
  ask: string;
  raw: Record<string, unknown>;
}

export interface SpotOrderbookLevel {
  price: string;
  size: string;
}

export interface SpotOrderbook {
  instId: string;
  bids: SpotOrderbookLevel[];
  asks: SpotOrderbookLevel[];
  raw: Record<string, unknown>;
}

export interface SpotTradeResult {
  orderId: string;
  filledTargetAmount?: string;
  filledSourceAmount?: string;
  avgPrice?: string;
  raw: Record<string, unknown>;
}

export interface ConvertTradeResult {
  orderId: string;
  filledTargetAmount?: string;
  raw: Record<string, unknown>;
}

export interface WithdrawalResult {
  withdrawalId: string;
  state?: string;
  raw: Record<string, unknown>;
}

export interface WithdrawalStatus {
  withdrawalId: string;
  state: string;
  txId?: string;
  raw: Record<string, unknown>;
}

export interface FeeRate {
  maker: string;
  taker: string;
  raw: Record<string, unknown>;
}

export interface RouteSelectionContext {
  objective: Objective;
}
