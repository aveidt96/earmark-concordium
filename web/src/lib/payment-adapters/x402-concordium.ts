import "server-only";
import {
  CCD_ASSET_IDENTIFIER,
  CONCORDIUM_TESTNET_CAIP2,
} from "@x402/concordium";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { getConcordiumConfig } from "../concordium";
import { createMultichainX402Router } from "../x402-router";
import { handleX402ToolRequest } from "../x402-tool-merchant";
import { getX402Tool, type X402ToolDefinition } from "../x402-tools";
import {
  PaymentAdapterError,
  type DestinationVerification,
  type PaymentAdapter,
  type PaymentIntent,
  type PaymentQuote,
  type SettlementReceipt,
} from "./types";

interface X402ConcordiumContext {
  targetUrl: URL;
  selectedTool: X402ToolDefinition | null;
  paymentRequired: PaymentRequired;
  requirements: PaymentRequirements;
}

export const x402ConcordiumAdapter: PaymentAdapter = {
  id: "x402-concordium",
  capabilities: {
    id: "x402-concordium",
    name: "Concordium x402 Micropayments",
    description:
      "HTTP 402 challenge-response micropayments settled on Concordium Testnet with sponsor-paid gas.",
    network: CONCORDIUM_TESTNET_CAIP2,
    asset: CCD_ASSET_IDENTIFIER,
    gasSponsored: true,
    supportsMemo: false,
    supportsToolCatalog: true,
    requiresAllowlist: true,
  },

  async quote(intent: PaymentIntent): Promise<PaymentQuote> {
    let config: ReturnType<typeof getConcordiumConfig>;
    try {
      config = getConcordiumConfig();
    } catch (err) {
      throw new PaymentAdapterError(
        err instanceof Error ? err.message : "INVALID_CONCORDIUM_CONFIG",
        400,
      );
    }

    let selectedTool: X402ToolDefinition | null = null;
    if (intent.toolId) {
      selectedTool = getX402Tool(intent.toolId);
      if (!selectedTool) {
        throw new PaymentAdapterError("UNKNOWN_X402_TOOL", 400, intent.toolId);
      }
    }

    const effectiveAmountMinor = selectedTool
      ? selectedTool.priceMicroCcd
      : (intent.amountMinor ?? "1000");

    let targetUrl: URL;
    if (selectedTool) {
      targetUrl = new URL(
        `/api/merchant/tools/${encodeURIComponent(selectedTool.id)}`,
        intent.requestUrl,
      );
    } else if (intent.merchantUrl) {
      try {
        targetUrl = new URL(intent.merchantUrl);
      } catch {
        throw new PaymentAdapterError("INVALID_MERCHANT_URL", 400);
      }
      if (targetUrl.protocol !== "https:") {
        throw new PaymentAdapterError("MERCHANT_URL_HTTPS_REQUIRED", 400);
      }
    } else {
      targetUrl = new URL(
        `/api/merchant/mock-402?amount=${encodeURIComponent(effectiveAmountMinor)}`,
        intent.requestUrl,
      );
    }

    const challengeRes = selectedTool
      ? await handleX402ToolRequest(
          new Request(targetUrl, { method: "GET" }),
          selectedTool.id,
        )
      : await fetch(targetUrl, { method: "GET", cache: "no-store" });

    if (challengeRes.status !== 402) {
      throw new PaymentAdapterError(
        "EXPECTED_HTTP_402_CHALLENGE",
        502,
        `HTTP ${challengeRes.status}`,
      );
    }

    const paymentRequiredHeader = challengeRes.headers.get("payment-required");
    if (!paymentRequiredHeader) {
      throw new PaymentAdapterError("MISSING_PAYMENT_REQUIRED_HEADER", 502);
    }

    const paymentRequired = decodePaymentRequiredHeader(paymentRequiredHeader);
    const router = createMultichainX402Router(config);

    let requirements: PaymentRequirements;
    try {
      ({ requirements } = router.selectRequirements(paymentRequired));
    } catch (selectErr) {
      throw new PaymentAdapterError(
        selectErr instanceof Error
          ? selectErr.message
          : "UNSUPPORTED_X402_NETWORK",
        400,
      );
    }

    const context: X402ConcordiumContext = {
      targetUrl,
      selectedTool,
      paymentRequired,
      requirements,
    };

    const effectiveCategory = selectedTool?.category ?? intent.category;

    return {
      rail: "x402-concordium",
      network: requirements.network || config.network,
      asset: requirements.asset || config.asset,
      currency: "CCD",
      amountMinor: requirements.amount,
      destination: requirements.payTo,
      ...(effectiveCategory ? { category: effectiveCategory } : {}),
      ...(selectedTool
        ? {
            toolId: selectedTool.id,
            toolName: selectedTool.name,
            dataSource: selectedTool.dataSourceLabel,
          }
        : {}),
      adapterContext: context,
    };
  },

  verifyDestination(
    destination: string,
    allowedMerchants: readonly string[],
  ): DestinationVerification {
    const trimmed = destination.trim();
    if (!trimmed) {
      return {
        valid: false,
        errorCode: "INVALID_DESTINATION",
        reason: "x402 payTo destination is empty.",
        httpStatus: 400,
      };
    }
    if (!allowedMerchants.includes(trimmed)) {
      return {
        valid: false,
        errorCode: "UNAPPROVED_MERCHANT",
        reason: "x402 payTo destination is not in the mandate allowlist.",
        httpStatus: 403,
      };
    }
    return {
      valid: true,
      normalizedDestination: trimmed,
    };
  },

  async execute(
    _intent: PaymentIntent,
    quote: PaymentQuote,
  ): Promise<SettlementReceipt> {
    const context = quote.adapterContext as X402ConcordiumContext | undefined;
    if (!context) {
      throw new PaymentAdapterError("MISSING_X402_QUOTE_CONTEXT", 500);
    }

    const config = getConcordiumConfig();
    const router = createMultichainX402Router(config);
    const paymentPayload = await router.signPaymentPayload(
      context.paymentRequired,
      context.requirements,
    );

    const settleRes = context.selectedTool
      ? await handleX402ToolRequest(
          new Request(context.targetUrl, {
            method: "POST",
            headers: {
              "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(paymentPayload),
            },
          }),
          context.selectedTool.id,
        )
      : await fetch(context.targetUrl, {
          method: "POST",
          cache: "no-store",
          headers: {
            "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(paymentPayload),
          },
        });

    const settleJson = (await settleRes.json().catch(() => ({}))) as {
      txHash?: string;
      transaction?: string;
      explorerUrl?: string;
      error?: string;
      detail?: string;
      dataSource?: string;
      fetchedAt?: string;
      fallbackUsed?: boolean;
      fallbackReason?: string;
      summary?: string;
      liveData?: Record<string, unknown>;
    };

    let txHash = settleJson.txHash || settleJson.transaction;
    const paymentResponseHeader = settleRes.headers.get("payment-response");
    if (!txHash && paymentResponseHeader) {
      try {
        const decoded = decodePaymentResponseHeader(paymentResponseHeader);
        if (decoded.transaction) {
          txHash = decoded.transaction;
        }
      } catch {
        // Fall through to status check below.
      }
    }

    if (!settleRes.ok || !txHash) {
      throw new PaymentAdapterError(
        settleJson.error || "X402_SETTLEMENT_FAILED",
        502,
        settleJson.detail,
      );
    }

    const network = context.requirements.network || config.network;
    const explorerUrl =
      settleJson.explorerUrl || router.buildExplorerUrl(txHash, network);

    return {
      rail: "x402-concordium",
      network,
      asset: quote.asset,
      destination: quote.destination,
      amountMinor: quote.amountMinor,
      txHash,
      explorerUrl,
      fetchedAt: settleJson.fetchedAt || new Date().toISOString(),
      ...(quote.toolId ? { toolId: quote.toolId } : {}),
      ...(quote.toolName ? { toolName: quote.toolName } : {}),
      ...(quote.category ? { category: quote.category } : {}),
      ...(settleJson.dataSource || quote.dataSource
        ? { dataSource: settleJson.dataSource ?? quote.dataSource }
        : {}),
      ...(settleJson.summary ? { summary: settleJson.summary } : {}),
      ...(settleJson.liveData ? { liveData: settleJson.liveData } : {}),
      ...(typeof settleJson.fallbackUsed === "boolean"
        ? { fallbackUsed: settleJson.fallbackUsed }
        : {}),
      ...(settleJson.fallbackReason
        ? { fallbackReason: settleJson.fallbackReason }
        : {}),
    };
  },
};
