import "server-only";
import {
  CCD_ASSET_IDENTIFIER,
  CONCORDIUM_ADDRESS_REGEX,
  CONCORDIUM_TESTNET_CAIP2,
} from "@x402/concordium";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import {
  buildConcordiumTxUrl,
  createConcordiumClientScheme,
  createConcordiumFacilitatorScheme,
  getConcordiumConfig,
} from "../concordium";
import {
  PaymentAdapterError,
  type DestinationVerification,
  type PaymentAdapter,
  type PaymentIntent,
  type PaymentQuote,
  type SettlementReceipt,
} from "./types";

const MAX_TRANSFER_MICRO_CCD = 999_999_999_999_999_999n;

export function validateBareConcordiumAddress(raw: string | undefined): {
  valid: boolean;
  normalized?: string;
  errorCode?: string;
  reason?: string;
} {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) {
    return {
      valid: false,
      errorCode: "MISSING_RECIPIENT_ADDRESS",
      reason: "recipientAddress is required.",
    };
  }
  if (trimmed.includes(":") || /^ccd:/i.test(trimmed)) {
    return {
      valid: false,
      errorCode: "INVALID_RECIPIENT_ADDRESS",
      reason:
        "recipientAddress must be a bare 50-character Base58 Concordium address without any ccd:<chain-id>: prefix.",
    };
  }
  if (trimmed.length !== 50 || !CONCORDIUM_ADDRESS_REGEX.test(trimmed)) {
    return {
      valid: false,
      errorCode: "INVALID_RECIPIENT_ADDRESS",
      reason:
        "recipientAddress must be a valid 50-character Base58 Concordium account address.",
    };
  }
  return { valid: true, normalized: trimmed };
}

export const directTransferConcordiumAdapter: PaymentAdapter = {
  id: "direct-transfer-concordium",
  capabilities: {
    id: "direct-transfer-concordium",
    name: "Direct Concordium CCD Transfer",
    description:
      "Policy-gated direct CCD transfer on Concordium Testnet from the agent wallet with sponsor-paid gas.",
    network: CONCORDIUM_TESTNET_CAIP2,
    asset: CCD_ASSET_IDENTIFIER,
    gasSponsored: true,
    supportsMemo: true,
    supportsToolCatalog: false,
    requiresAllowlist: true,
  },

  async quote(intent: PaymentIntent): Promise<PaymentQuote> {
    const addrCheck = validateBareConcordiumAddress(intent.recipientAddress);
    if (!addrCheck.valid || !addrCheck.normalized) {
      throw new PaymentAdapterError(
        addrCheck.errorCode || "INVALID_RECIPIENT_ADDRESS",
        400,
        addrCheck.reason,
      );
    }

    const amountRaw = intent.amountMicroCcd?.trim() ?? "";
    if (!/^[1-9][0-9]{0,17}$/.test(amountRaw)) {
      throw new PaymentAdapterError(
        "INVALID_AMOUNT_MICRO_CCD",
        400,
        "amountMicroCcd must be a positive integer string.",
      );
    }
    const amountBig = BigInt(amountRaw);
    if (amountBig <= 0n || amountBig > MAX_TRANSFER_MICRO_CCD) {
      throw new PaymentAdapterError(
        "INVALID_AMOUNT_MICRO_CCD",
        400,
        "amountMicroCcd out of supported range.",
      );
    }

    const memo = intent.memo?.trim();

    return {
      rail: "direct-transfer-concordium",
      network: CONCORDIUM_TESTNET_CAIP2,
      asset: CCD_ASSET_IDENTIFIER,
      currency: "CCD",
      amountMinor: amountRaw,
      destination: addrCheck.normalized,
      ...(memo ? { memo: memo.slice(0, 256) } : {}),
    };
  },

  verifyDestination(
    destination: string,
    allowedMerchants: readonly string[],
  ): DestinationVerification {
    const addrCheck = validateBareConcordiumAddress(destination);
    if (!addrCheck.valid || !addrCheck.normalized) {
      return {
        valid: false,
        errorCode: addrCheck.errorCode || "INVALID_RECIPIENT_ADDRESS",
        ...(addrCheck.reason ? { reason: addrCheck.reason } : {}),
        httpStatus: 400,
      };
    }

    if (!allowedMerchants.includes(addrCheck.normalized)) {
      return {
        valid: false,
        errorCode: "UNAPPROVED_MERCHANT",
        reason:
          "recipientAddress is not in the active mandate's approved_merchants allowlist.",
        httpStatus: 403,
      };
    }

    return {
      valid: true,
      normalizedDestination: addrCheck.normalized,
    };
  },

  async execute(
    _intent: PaymentIntent,
    quote: PaymentQuote,
  ): Promise<SettlementReceipt> {
    const config = getConcordiumConfig();

    const requirements: PaymentRequirements = {
      scheme: "exact",
      network: config.network,
      asset: config.asset,
      amount: quote.amountMinor,
      payTo: quote.destination,
      maxTimeoutSeconds: 300,
      extra: { feePayer: config.sponsorAddress },
    };

    const clientScheme = createConcordiumClientScheme(config);
    const signed = await clientScheme.createPaymentPayload(2, requirements);

    const paymentPayload: PaymentPayload = {
      x402Version: 2,
      resource: {
        url: `concordium://transfer/${quote.destination}`,
        description: quote.memo || "Earmark direct Concordium CCD transfer",
        mimeType: "application/json",
      },
      accepted: requirements,
      payload: signed.payload,
    };

    const facilitator = createConcordiumFacilitatorScheme(config);
    const verification = await facilitator.verify(paymentPayload, requirements);
    if (!verification.isValid) {
      throw new PaymentAdapterError(
        verification.invalidReason || "DIRECT_TRANSFER_VERIFICATION_FAILED",
        502,
        verification.invalidMessage,
      );
    }

    const settlement = await facilitator.settle(paymentPayload, requirements);
    if (!settlement.success || !settlement.transaction) {
      throw new PaymentAdapterError(
        settlement.errorReason || "DIRECT_TRANSFER_SETTLEMENT_FAILED",
        502,
        settlement.errorMessage,
      );
    }

    const txHash = settlement.transaction;
    return {
      rail: "direct-transfer-concordium",
      network: settlement.network || config.network,
      asset: quote.asset,
      destination: quote.destination,
      amountMinor: quote.amountMinor,
      txHash,
      explorerUrl: buildConcordiumTxUrl(txHash),
      fetchedAt: new Date().toISOString(),
      ...(quote.memo ? { memo: quote.memo } : {}),
    };
  },
};
