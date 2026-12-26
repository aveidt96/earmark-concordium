export type PaymentRailId =
  | "x402-concordium"
  | "direct-transfer-concordium"
  | "evm-erc20-base-sepolia"
  | "evm-swap-base-sepolia";

export interface SwapQuotePayload {
  quoteId: string;
  ownerAddress: string;
  routerAddress: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  expectedAmountOut: string;
  amountOutMin: string;
  slippageBps: number;
  poolFee: number;
  deadline: number;
  issuedAt: number;
  expiresAt: number;
  network: string;
  currency: string;
}

export interface SwapExecutionParams {
  quoteToken: string;
  routerAddress: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  amountOutMin: string;
  slippageBps: number;
  deadline: number;
  poolFee?: number;
  quoteId?: string;
}

export interface PaymentIntent {
  rail: PaymentRailId;
  requestId: string;
  ownerAddress: string;
  requestUrl: string;
  mandateId?: string;
  // x402-concordium fields
  toolId?: string;
  merchantUrl?: string;
  amountMinor?: string;
  category?: string;
  allowedCategories?: string[];
  allowedMerchants?: string[];
  decisionSummary?: string;
  // direct-transfer-concordium & evm-erc20-base-sepolia fields
  recipientAddress?: string;
  amountMicroCcd?: string;
  amountMicroUsdc?: string;
  memo?: string;
  // evm-swap-base-sepolia fields
  swap?: SwapExecutionParams;
  // step-up HITL approval override
  requireApproval?: boolean;
}

export interface PaymentQuote {
  rail: PaymentRailId;
  network: string;
  asset: string;
  currency: string;
  amountMinor: string;
  destination: string;
  description?: string;
  category?: string;
  toolId?: string;
  toolName?: string;
  dataSource?: string;
  memo?: string;
  swap?: SwapQuotePayload;
  adapterContext?: unknown;
}

export interface DestinationVerification {
  valid: boolean;
  normalizedDestination?: string;
  errorCode?: string;
  reason?: string;
  httpStatus?: number;
}

export interface SettlementReceipt {
  rail: PaymentRailId;
  network: string;
  asset: string;
  destination: string;
  amountMinor: string;
  txHash: string;
  explorerUrl: string;
  fetchedAt: string;
  toolId?: string;
  toolName?: string;
  category?: string;
  dataSource?: string;
  summary?: string;
  liveData?: Record<string, unknown>;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  memo?: string;
  swap?: SwapQuotePayload;
}

export interface PaymentAdapterCapabilities {
  id: PaymentRailId;
  name: string;
  description: string;
  network: string;
  asset: string;
  gasSponsored: boolean;
  supportsMemo: boolean;
  supportsToolCatalog: boolean;
  requiresAllowlist: boolean;
  supportsSwaps?: boolean;
}

export interface PaymentAdapter {
  readonly id: PaymentRailId;
  readonly capabilities: PaymentAdapterCapabilities;
  quote(intent: PaymentIntent): Promise<PaymentQuote>;
  verifyDestination(
    destination: string,
    allowedMerchants: readonly string[],
  ): DestinationVerification;
  execute(
    intent: PaymentIntent,
    quote: PaymentQuote,
  ): Promise<SettlementReceipt>;
}

export class PaymentAdapterError extends Error {
  readonly code: string;
  readonly status: number;
  readonly detail?: string;

  constructor(code: string, status = 400, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "PaymentAdapterError";
    this.code = code;
    this.status = status;
    if (detail !== undefined) {
      this.detail = detail;
    }
  }
}
