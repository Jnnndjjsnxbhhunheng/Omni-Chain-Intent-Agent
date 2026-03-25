import type {
  BalanceSnapshot,
  ConvertQuote,
  ConvertTradeResult,
  FeeRate,
  SpotInstrument,
  SpotOrderbook,
  SpotTicker,
  SpotTradeResult,
  WithdrawalOption,
  WithdrawalResult,
  WithdrawalStatus,
} from "../types/domain.js";

export interface PlaceSpotOrderRequest {
  instId: string;
  side: "buy" | "sell";
  ordType: "market";
  sz: string;
  tgtCcy?: "base_ccy" | "quote_ccy";
}

export interface EstimateConvertQuoteRequest {
  fromAsset: string;
  toAsset: string;
  amount: string;
}

export interface PlaceConvertOrderRequest {
  quoteId: string;
  fromAsset: string;
  toAsset: string;
  amount: string;
}

export interface PlaceWithdrawalRequest {
  asset: string;
  amount: string;
  address: string;
  chain: string;
}

export interface AtkAdapter {
  getTradingBalances(assets?: string[]): Promise<BalanceSnapshot[]>;
  getFundingBalances(assets?: string[]): Promise<BalanceSnapshot[]>;
  transfer(params: {
    asset: string;
    amount: string;
    from: "trading" | "funding";
    to: "trading" | "funding";
  }): Promise<{ transferId?: string; raw: Record<string, unknown> }>;
  getFeeRate(instType: "SPOT"): Promise<FeeRate>;
  getSpotInstruments(): Promise<SpotInstrument[]>;
  getTicker(instId: string): Promise<SpotTicker>;
  getOrderbook(instId: string, depth?: number): Promise<SpotOrderbook>;
  placeSpotOrder(request: PlaceSpotOrderRequest): Promise<SpotTradeResult>;
}

export interface NativeOkxAdapter {
  estimateConvertQuote(request: EstimateConvertQuoteRequest): Promise<ConvertQuote>;
  placeConvertOrder(request: PlaceConvertOrderRequest): Promise<ConvertTradeResult>;
  getWithdrawalOptions(asset: string): Promise<WithdrawalOption[]>;
  submitWithdrawal(request: PlaceWithdrawalRequest): Promise<WithdrawalResult>;
  getWithdrawalStatus(withdrawalId: string): Promise<WithdrawalStatus>;
}
