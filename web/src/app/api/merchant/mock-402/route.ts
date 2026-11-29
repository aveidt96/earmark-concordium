import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import {
  buildConcordiumTxUrl,
  createConcordiumFacilitatorScheme,
  getConcordiumMerchantConfig,
} from "../../../../lib/concordium";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseAmount(raw: string | null | undefined): string {
  const value = raw?.trim() || "1000";
  if (!/^[1-9][0-9]{0,17}$/.test(value)) {
    throw new Error("INVALID_AMOUNT");
  }
  return value;
}

async function handleMock402(request: Request) {
  try {
    const config = getConcordiumMerchantConfig();
    const url = new URL(request.url);
    const amount = parseAmount(url.searchParams.get("amount"));

    const requirements: PaymentRequirements = {
      scheme: "exact",
      network: config.network,
      asset: config.asset,
      amount,
      payTo: config.merchantAddress,
      maxTimeoutSeconds: 300,
      extra: { feePayer: config.sponsorAddress },
    };

    const paymentRequired: PaymentRequired = {
      x402Version: 2,
      error: "Payment required",
      resource: {
        url: request.url,
        description: "Earmark Concordium x402 testnet resource",
        mimeType: "application/json",
      },
      accepts: [requirements],
    };

    const signatureHeader = request.headers.get("payment-signature");
    if (!signatureHeader) {
      return Response.json(
        { error: "PAYMENT_REQUIRED", paymentRequired },
        {
          status: 402,
          headers: {
            "PAYMENT-REQUIRED": encodePaymentRequiredHeader(paymentRequired),
            "Cache-Control": "no-store",
          },
        },
      );
    }

    const paymentPayload = decodePaymentSignatureHeader(signatureHeader);
    const facilitator = createConcordiumFacilitatorScheme(config);

    const verification = await facilitator.verify(paymentPayload, requirements);
    if (!verification.isValid) {
      return Response.json(
        {
          error: verification.invalidReason || "PAYMENT_VERIFICATION_FAILED",
          detail: verification.invalidMessage,
          paymentRequired,
        },
        {
          status: 402,
          headers: {
            "PAYMENT-REQUIRED": encodePaymentRequiredHeader(paymentRequired),
            "Cache-Control": "no-store",
          },
        },
      );
    }

    const settlement = await facilitator.settle(paymentPayload, requirements);
    if (!settlement.success || !settlement.transaction) {
      return Response.json(
        {
          error: settlement.errorReason || "PAYMENT_SETTLEMENT_FAILED",
          detail: settlement.errorMessage,
          paymentRequired,
        },
        {
          status: 402,
          headers: {
            "PAYMENT-REQUIRED": encodePaymentRequiredHeader(paymentRequired),
            "Cache-Control": "no-store",
          },
        },
      );
    }

    const explorerUrl = buildConcordiumTxUrl(settlement.transaction);
    return Response.json(
      {
        ok: true,
        txHash: settlement.transaction,
        explorerUrl,
        network: settlement.network,
        payer: settlement.payer ?? verification.payer,
        payTo: requirements.payTo,
        amount: requirements.amount,
        asset: requirements.asset,
      },
      {
        status: 200,
        headers: {
          "PAYMENT-RESPONSE": encodePaymentResponseHeader(settlement),
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "MOCK_402_HANDLER_FAILED";
    return Response.json(
      { error: message },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export function GET(request: Request) {
  return handleMock402(request);
}

export function POST(request: Request) {
  return handleMock402(request);
}
