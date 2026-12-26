import "server-only";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import { z } from "zod";
import {
  ensureOwnerAddressColumns,
  getConcordiumConfig,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
} from "../concordium";
import { POLICY_VERSION } from "../concordium-settle-engine";
import { buildMultichainTxUrl } from "../x402-router";
import {
  PaymentError,
  fingerprint,
  minorSchema,
  newAttempt,
  type Mandate,
  type PaymentInput,
  type Principal,
} from "../../server/paypal/domain";
import { authorize } from "../../server/paypal/policy";
import {
  createOrGetPendingApproval,
  resolveStepUpThresholdMinor,
} from "./approvals";
import { getPaymentAdapter } from "./registry";
import {
  PaymentAdapterError,
  type PaymentIntent,
  type PaymentRailId,
  type SwapQuotePayload,
} from "./types";

const x402ExecuteSchema = z.strictObject({
  rail: z.literal("x402-concordium"),
  requestId: z.string().trim().min(1).max(128).optional(),
  mandateId: z.string().uuid().optional(),
  toolId: z.string().trim().min(1).max(64).optional(),
  merchantUrl: z.string().url().max(2048).optional(),
  amountMinor: minorSchema.optional(),
  category: z.string().trim().min(1).max(64).optional(),
  allowedCategories: z.array(z.string().min(1).max(64)).min(1).optional(),
  allowedMerchants: z.array(z.string().min(1).max(120)).min(1).optional(),
  decisionSummary: z.string().trim().min(1).max(500).optional(),
  requireApproval: z.boolean().optional(),
});

const directTransferExecuteSchema = z.strictObject({
  rail: z.literal("direct-transfer-concordium"),
  requestId: z.string().trim().min(1).max(128).optional(),
  mandateId: z.string().uuid().optional(),
  recipientAddress: z.string().trim().min(1).max(120),
  amountMicroCcd: minorSchema,
  memo: z.string().trim().min(1).max(256).optional(),
  decisionSummary: z.string().trim().min(1).max(500).optional(),
  requireApproval: z.boolean().optional(),
});

const evmErc20BaseSepoliaExecuteSchema = z.strictObject({
  rail: z.literal("evm-erc20-base-sepolia"),
  requestId: z.string().trim().min(1).max(128).optional(),
  mandateId: z.string().uuid().optional(),
  recipientAddress: z.string().trim().min(1).max(120),
  amountMicroUsdc: minorSchema,
  memo: z.string().trim().min(1).max(256).optional(),
  decisionSummary: z.string().trim().min(1).max(500).optional(),
  requireApproval: z.boolean().optional(),
});

const evmSwapBaseSepoliaExecuteSchema = z.strictObject({
  rail: z.literal("evm-swap-base-sepolia"),
  requestId: z.string().trim().min(1).max(128).optional(),
  mandateId: z.string().uuid().optional(),
  quoteToken: z.string().trim().min(1).max(4096),
  quoteId: z.string().trim().min(1).max(128).optional(),
  routerAddress: z.string().trim().min(1).max(120),
  tokenIn: z.string().trim().min(1).max(120),
  tokenOut: z.string().trim().min(1).max(120),
  amountIn: minorSchema,
  amountOutMin: minorSchema,
  slippageBps: z.number().int().min(1).max(10_000),
  deadline: z.number().int().positive(),
  poolFee: z
    .union([
      z.literal(100),
      z.literal(500),
      z.literal(3000),
      z.literal(10000),
    ])
    .optional(),
  memo: z.string().trim().min(1).max(256).optional(),
  decisionSummary: z.string().trim().min(1).max(500).optional(),
  requireApproval: z.boolean().optional(),
});

export const executePaymentSchema = z.discriminatedUnion("rail", [
  x402ExecuteSchema,
  directTransferExecuteSchema,
  evmErc20BaseSepoliaExecuteSchema,
  evmSwapBaseSepoliaExecuteSchema,
]);

export function resolveMandateCurrency(
  mandateCurrency: string,
  ownerAddress: string,
): string {
  const upper = mandateCurrency.trim().toUpperCase();
  // Legacy 001_sandbox.sql CHECK constraint stored 'USD' for Concordium CCD mandates.
  if (
    upper === "USD" &&
    (ownerAddress === "judge-sandbox" ||
      CONCORDIUM_ADDRESS_REGEX.test(ownerAddress))
  ) {
    return "CCD";
  }
  return upper;
}

function safeErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const line = error.message.split("\n")[0]?.trim() || "";
  if (!line || /postgres(ql)?:\/\//i.test(line)) return fallback;
  return line.slice(0, 160);
}

export interface UnifiedPaymentResult {
  status: number;
  body: Record<string, unknown>;
}

export async function executeUnifiedPayment(params: {
  ownerAddress: string;
  requestUrl: string;
  rawBody: unknown;
  headerRequestId?: string | null;
  approvedApprovalId?: string;
}): Promise<UnifiedPaymentResult> {
  const {
    ownerAddress,
    requestUrl,
    rawBody,
    headerRequestId,
    approvedApprovalId,
  } = params;
  let pool: pg.Pool | undefined;

  try {
    const parsed = executePaymentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return {
        status: 400,
        body: {
          error: "INVALID_PAYMENT_REQUEST",
          details: parsed.error.issues.map((issue) => issue.message),
          policyVersion: POLICY_VERSION,
        },
      };
    }

    const requestId =
      parsed.data.requestId?.trim() || headerRequestId?.trim() || "";
    if (!requestId || requestId.length > 128) {
      return {
        status: 400,
        body: {
          error: "REQUEST_ID_REQUIRED",
          detail:
            "Provide an Idempotency-Key header or requestId in the JSON body.",
          policyVersion: POLICY_VERSION,
        },
      };
    }

    const rail: PaymentRailId = parsed.data.rail;
    const adapter = getPaymentAdapter(rail);
    const { concordiumAgentId } = getPublicConcordiumAgentInfo();

    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureOwnerAddressColumns(pool);

    // 1. Rail-agnostic Neon idempotency check before quoting or signing.
    const existingRes = await pool.query<{
      attempt_id: string;
      mandate_id: string;
      merchant_id: string;
      amount_minor: string;
      network: string | null;
      tool_id: string | null;
      category: string | null;
      request_id: string | null;
      policy_version: string | null;
      concordium_tx_hash: string | null;
      concordium_agent_id: string | null;
      record: {
        rail?: string;
        memo?: string;
        swap?: SwapQuotePayload;
        x402Tool?: {
          toolName?: string;
          dataSource?: string;
          summary?: string | null;
        };
      } | null;
      consumed_minor: string;
      cap_minor: string;
      reserved_minor: string;
      created_at: Date;
    }>(
      `SELECT a.id AS attempt_id, a.mandate_id, a.merchant_id, a.amount_minor::text,
              a.network, a.tool_id, a.category, a.request_id, a.policy_version,
              a.concordium_tx_hash, a.concordium_agent_id, a.record, a.created_at,
              m.consumed_minor::text, m.cap_minor::text, m.reserved_minor::text
       FROM earmark_paypal.attempts a
       JOIN earmark_paypal.mandates m ON m.id = a.mandate_id
       WHERE a.request_id = $1 AND a.owner_address = $2 AND a.concordium_tx_hash IS NOT NULL
       LIMIT 1`,
      [requestId, ownerAddress],
    );

    const existing = existingRes.rows[0];
    if (existing && existing.concordium_tx_hash) {
      const replayNetwork = existing.network || adapter.capabilities.network;
      const replayRail = existing.record?.rail || rail;
      const remainingBig =
        BigInt(existing.cap_minor) -
        BigInt(existing.consumed_minor) -
        BigInt(existing.reserved_minor);

      return {
        status: 200,
        body: {
          ok: true,
          idempotentReplay: true,
          rail: replayRail,
          requestId: existing.request_id ?? requestId,
          policyVersion: existing.policy_version ?? POLICY_VERSION,
          network: replayNetwork,
          asset: adapter.capabilities.asset,
          destination: existing.merchant_id,
          amountMinor: existing.amount_minor,
          txHash: existing.concordium_tx_hash,
          explorerUrl: buildMultichainTxUrl(
            existing.concordium_tx_hash,
            replayNetwork,
          ),
          concordiumAgentId: existing.concordium_agent_id ?? concordiumAgentId,
          mandateId: existing.mandate_id,
          attemptId: existing.attempt_id,
          consumedMinor: existing.consumed_minor,
          capMinor: existing.cap_minor,
          remainingMinor: (remainingBig > 0n ? remainingBig : 0n).toString(),
          fetchedAt: existing.created_at.toISOString(),
          ...(existing.tool_id ? { toolId: existing.tool_id } : {}),
          ...(existing.category ? { category: existing.category } : {}),
          ...(existing.record?.memo ? { memo: existing.record.memo } : {}),
          ...(existing.record?.swap ? { swap: existing.record.swap } : {}),
          ...(existing.record?.x402Tool?.toolName
            ? { toolName: existing.record.x402Tool.toolName }
            : {}),
          ...(existing.record?.x402Tool?.summary
            ? { summary: existing.record.x402Tool.summary }
            : {}),
        },
      };
    }

    // 2. Load owner's ACTIVE mandate and approved_merchants allowlist from Neon.
    const requestedMandateId = parsed.data.mandateId?.trim();
    const mandateRes = requestedMandateId
      ? await pool.query<{
          id: string;
          owner_id: string;
          agent_id: string;
          currency: string;
          cap_minor: string;
          per_transaction_minor: string;
          reserved_minor: string;
          consumed_minor: string;
          status: string;
          expires_at: Date;
          created_at: Date;
        }>(
          `SELECT id::text, owner_id, agent_id, currency, cap_minor::text,
                  per_transaction_minor::text, reserved_minor::text, consumed_minor::text,
                  status, expires_at, created_at
           FROM earmark_paypal.mandates
           WHERE id = $1 AND owner_address = $2 AND status = 'ACTIVE'
           LIMIT 1`,
          [requestedMandateId, ownerAddress],
        )
      : await pool.query<{
          id: string;
          owner_id: string;
          agent_id: string;
          currency: string;
          cap_minor: string;
          per_transaction_minor: string;
          reserved_minor: string;
          consumed_minor: string;
          status: string;
          expires_at: Date;
          created_at: Date;
        }>(
          `SELECT id::text, owner_id, agent_id, currency, cap_minor::text,
                  per_transaction_minor::text, reserved_minor::text, consumed_minor::text,
                  status, expires_at, created_at
           FROM earmark_paypal.mandates
           WHERE owner_address = $1 AND status = 'ACTIVE'
           ORDER BY CASE WHEN UPPER(currency) IN ('CCD', 'USD') THEN 0 ELSE 1 END,
                    created_at DESC
           LIMIT 1`,
          [ownerAddress],
        );

    const mandateRow = mandateRes.rows[0];
    if (!mandateRow) {
      if (requestedMandateId) {
        return {
          status: 404,
          body: {
            error: "MANDATE_NOT_FOUND",
            detail:
              "Requested mandate was not found, is not ACTIVE, or is not owned by this session.",
            mandateId: requestedMandateId,
            rail,
            requestId,
            policyVersion: POLICY_VERSION,
          },
        };
      }
      return {
        status: 403,
        body: {
          error: "BUDGET_EXHAUSTED",
          rail,
          requestId,
          policyVersion: POLICY_VERSION,
        },
      };
    }

    const merchantRes = await pool.query<{ merchant_id: string }>(
      `SELECT merchant_id
       FROM earmark_paypal.approved_merchants
       WHERE mandate_id = $1`,
      [mandateRow.id],
    );
    const dbMerchants = merchantRes.rows.map((r) => r.merchant_id);

    const remainingBeforeAttempt = (() => {
      const diff =
        BigInt(mandateRow.cap_minor) -
        BigInt(mandateRow.consumed_minor) -
        BigInt(mandateRow.reserved_minor);
      return (diff > 0n ? diff : 0n).toString();
    })();

    const intent: PaymentIntent =
      parsed.data.rail === "x402-concordium"
        ? {
            rail: "x402-concordium",
            requestId,
            ownerAddress,
            requestUrl,
            ...(parsed.data.toolId ? { toolId: parsed.data.toolId } : {}),
            ...(parsed.data.merchantUrl
              ? { merchantUrl: parsed.data.merchantUrl }
              : {}),
            ...(parsed.data.amountMinor
              ? { amountMinor: parsed.data.amountMinor }
              : {}),
            ...(parsed.data.category ? { category: parsed.data.category } : {}),
            ...(parsed.data.allowedCategories
              ? { allowedCategories: parsed.data.allowedCategories }
              : {}),
            ...(parsed.data.allowedMerchants
              ? { allowedMerchants: parsed.data.allowedMerchants }
              : {}),
            ...(parsed.data.decisionSummary
              ? { decisionSummary: parsed.data.decisionSummary }
              : {}),
          }
        : parsed.data.rail === "direct-transfer-concordium"
          ? {
              rail: "direct-transfer-concordium",
              requestId,
              ownerAddress,
              requestUrl,
              recipientAddress: parsed.data.recipientAddress,
              amountMicroCcd: parsed.data.amountMicroCcd,
              ...(parsed.data.memo ? { memo: parsed.data.memo } : {}),
              ...(parsed.data.decisionSummary
                ? { decisionSummary: parsed.data.decisionSummary }
                : {}),
            }
          : parsed.data.rail === "evm-erc20-base-sepolia"
            ? {
                rail: "evm-erc20-base-sepolia",
                requestId,
                ownerAddress,
                requestUrl,
                recipientAddress: parsed.data.recipientAddress,
                amountMicroUsdc: parsed.data.amountMicroUsdc,
                ...(parsed.data.memo ? { memo: parsed.data.memo } : {}),
                ...(parsed.data.decisionSummary
                  ? { decisionSummary: parsed.data.decisionSummary }
                  : {}),
              }
            : {
                rail: "evm-swap-base-sepolia",
                requestId,
                ownerAddress,
                requestUrl,
                swap: {
                  quoteToken: parsed.data.quoteToken,
                  routerAddress: parsed.data.routerAddress,
                  tokenIn: parsed.data.tokenIn,
                  tokenOut: parsed.data.tokenOut,
                  amountIn: parsed.data.amountIn,
                  amountOutMin: parsed.data.amountOutMin,
                  slippageBps: parsed.data.slippageBps,
                  deadline: parsed.data.deadline,
                  ...(parsed.data.poolFee !== undefined
                    ? { poolFee: parsed.data.poolFee }
                    : {}),
                  ...(parsed.data.quoteId !== undefined
                    ? { quoteId: parsed.data.quoteId }
                    : {}),
                },
                ...(parsed.data.memo ? { memo: parsed.data.memo } : {}),
                ...(parsed.data.decisionSummary
                  ? { decisionSummary: parsed.data.decisionSummary }
                  : {}),
              };

    // 3. Quote payment via selected adapter (pre-sign).
    const quote = await adapter.quote(intent);

    // Direct transfer and swap rails strictly enforce Neon approved_merchants (fail-closed).
    let allowedMerchants: string[];
    if (
      rail === "direct-transfer-concordium" ||
      rail === "evm-erc20-base-sepolia" ||
      rail === "evm-swap-base-sepolia"
    ) {
      allowedMerchants = dbMerchants;
    } else {
      const config = getConcordiumConfig();
      allowedMerchants =
        intent.allowedMerchants ??
        (dbMerchants.length > 0 ? dbMerchants : [config.merchantAddress]);
    }

    const recordBlockedAudit = async (
      reasonCode: string,
      detailNote?: string,
      extraFields?: Record<string, unknown>,
    ) => {
      const detail = JSON.stringify({
        rail,
        requestId,
        policyVersion: POLICY_VERSION,
        destination: quote.destination,
        amountMinor: quote.amountMinor,
        network: quote.network,
        toolId: quote.toolId ?? null,
        category: quote.category ?? null,
        memo: quote.memo ?? null,
        ...(quote.swap ? { swap: quote.swap } : {}),
        reason: reasonCode,
        ...(extraFields ?? {}),
        decisionSummary:
          detailNote ??
          intent.decisionSummary ??
          `Blocked before signing on ${rail} by deterministic policy (${reasonCode}).`,
      });
      await pool!
        .query(
          `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail, owner_address)
           VALUES ($1, NULL, 'PAYMENT_POLICY_BLOCKED', $2, $3)`,
          [mandateRow.id, detail, ownerAddress],
        )
        .catch(() => {});
    };

    // 3b. Cross-rail currency isolation (pre-sign, zero external RPC calls).
    const mandateCurrency = resolveMandateCurrency(
      mandateRow.currency,
      ownerAddress,
    );
    const railCurrency = quote.currency.trim().toUpperCase();
    if (mandateCurrency !== railCurrency) {
      const mismatchDetail = `Mandate currency (${mandateCurrency}) does not match rail currency (${railCurrency}) for ${rail}.`;
      await recordBlockedAudit("CURRENCY_MISMATCH", mismatchDetail, {
        mandateCurrency,
        railCurrency,
      });
      return {
        status: 403,
        body: {
          error: "CURRENCY_MISMATCH",
          detail: mismatchDetail,
          rail,
          mandateCurrency,
          railCurrency,
          requestId,
          policyVersion: POLICY_VERSION,
          network: quote.network,
          destination: quote.destination,
          amountMinor: quote.amountMinor,
          mandateId: mandateRow.id,
          consumedMinor: mandateRow.consumed_minor,
          capMinor: mandateRow.cap_minor,
          remainingMinor: remainingBeforeAttempt,
        },
      };
    }

    // 4. Adapter destination verification (pre-sign, fail-closed).
    const destinationCheck = adapter.verifyDestination(
      quote.destination,
      allowedMerchants,
    );
    if (!destinationCheck.valid) {
      const code = destinationCheck.errorCode || "UNAPPROVED_MERCHANT";
      await recordBlockedAudit(code, destinationCheck.reason);
      return {
        status: destinationCheck.httpStatus ?? 403,
        body: {
          error: code,
          ...(destinationCheck.reason
            ? { detail: destinationCheck.reason }
            : {}),
          rail,
          requestId,
          policyVersion: POLICY_VERSION,
          network: quote.network,
          destination: quote.destination,
          amountMinor: quote.amountMinor,
          mandateId: mandateRow.id,
          consumedMinor: mandateRow.consumed_minor,
          capMinor: mandateRow.cap_minor,
          remainingMinor: remainingBeforeAttempt,
        },
      };
    }

    // 5. Category allowlist + deterministic Neon policy check (pre-sign).
    if (
      quote.category &&
      intent.allowedCategories &&
      !intent.allowedCategories.includes(quote.category)
    ) {
      await recordBlockedAudit("CATEGORY_NOT_ALLOWED");
      return {
        status: 403,
        body: {
          error: "CATEGORY_NOT_ALLOWED",
          rail,
          requestId,
          policyVersion: POLICY_VERSION,
          network: quote.network,
          destination: quote.destination,
          amountMinor: quote.amountMinor,
          category: quote.category,
          mandateId: mandateRow.id,
          consumedMinor: mandateRow.consumed_minor,
          capMinor: mandateRow.cap_minor,
          remainingMinor: remainingBeforeAttempt,
        },
      };
    }

    const now = Date.now();
    const actor: Principal = {
      ownerId: mandateRow.owner_id,
      subjectId: mandateRow.agent_id,
      role: "agent",
    };

    const mandate: Mandate = {
      id: mandateRow.id,
      ownerId: mandateRow.owner_id,
      agentId: mandateRow.agent_id,
      currency: mandateRow.currency as Mandate["currency"],
      capMinor: mandateRow.cap_minor,
      perTransactionMinor: mandateRow.per_transaction_minor,
      reservedMinor: mandateRow.reserved_minor,
      consumedMinor: mandateRow.consumed_minor,
      status: mandateRow.status as Mandate["status"],
      expiresAt: mandateRow.expires_at.toISOString(),
      createdAt: mandateRow.created_at.toISOString(),
      merchants: allowedMerchants,
    };

    const purchaseKey = `${rail}-${randomUUID()}`;
    const paymentInput: PaymentInput = {
      mandateId: mandate.id,
      purchaseKey,
      merchantId: destinationCheck.normalizedDestination ?? quote.destination,
      amountMinor: quote.amountMinor,
      currency: mandate.currency,
    };

    try {
      authorize(actor, mandate, paymentInput, now);
    } catch (err) {
      const code =
        err instanceof PaymentError ? err.code : "SPENDING_POLICY_REJECTED";
      await recordBlockedAudit(code);
      return {
        status: 403,
        body: {
          error: code,
          rail,
          requestId,
          policyVersion: POLICY_VERSION,
          network: quote.network,
          destination: paymentInput.merchantId,
          amountMinor: quote.amountMinor,
          mandateId: mandate.id,
          consumedMinor: mandate.consumedMinor,
          capMinor: mandate.capMinor,
          remainingMinor: remainingBeforeAttempt,
        },
      };
    }

    // 5b. Non-blocking Step-Up HITL gate (EU AI Act Article 14 human oversight).
    // Runs strictly AFTER address validation, currency isolation, allowlist, and authorize().
    const stepUpThreshold = resolveStepUpThresholdMinor();
    const exceedsStepUpThreshold =
      stepUpThreshold !== null && BigInt(quote.amountMinor) > stepUpThreshold;
    const explicitStepUp = parsed.data.requireApproval === true;

    if (!approvedApprovalId && (explicitStepUp || exceedsStepUpThreshold)) {
      const reason = explicitStepUp
        ? "EXPLICIT_STEP_UP_REQUIRED"
        : "EXCEEDS_STEP_UP_THRESHOLD";
      const boundIntentPayload: Record<string, unknown> = {
        ...parsed.data,
        requestId,
        mandateId: mandate.id,
      };
      const { approval, created } = await createOrGetPendingApproval(pool, {
        requestId,
        mandateId: mandate.id,
        ownerAddress,
        rail,
        currency: railCurrency,
        amountMinor: quote.amountMinor,
        destination: paymentInput.merchantId,
        intentPayload: boundIntentPayload,
        reason,
      });

      if (created) {
        await pool
          .query(
            `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail, owner_address)
             VALUES ($1, NULL, 'PAYMENT_APPROVAL_REQUESTED', $2, $3)`,
            [
              mandate.id,
              JSON.stringify({
                approvalId: approval.id,
                requestId,
                rail,
                currency: railCurrency,
                amountMinor: quote.amountMinor,
                destination: paymentInput.merchantId,
                reason,
                expiresAt: approval.expiresAt,
                policyVersion: POLICY_VERSION,
                oversight: "eu-ai-act-article-14",
              }),
              ownerAddress,
            ],
          )
          .catch(() => {});
      }

      return {
        status: 202,
        body: {
          ok: false,
          status: "PENDING_APPROVAL",
          approvalId: approval.id,
          approvalStatus: approval.status,
          requestId,
          rail,
          currency: railCurrency,
          amountMinor: quote.amountMinor,
          destination: paymentInput.merchantId,
          reason,
          expiresAt: approval.expiresAt,
          policyVersion: POLICY_VERSION,
          oversight: "eu-ai-act-article-14",
        },
      };
    }

    // 6. Execute payment through selected adapter.
    const receipt = await adapter.execute(intent, quote);

    // 7. Transactional Neon ledger debit + audit log recording the rail used.
    const attempt = newAttempt(paymentInput, mandate, now);
    const fp = fingerprint(paymentInput);
    let updatedConsumedMinor = mandateRow.consumed_minor;
    let updatedCapMinor = mandateRow.cap_minor;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `SELECT id FROM earmark_paypal.mandates
         WHERE id = $1 AND owner_address = $2
         FOR UPDATE`,
        [mandate.id, ownerAddress],
      );

      if (
        rail === "x402-concordium" &&
        !dbMerchants.includes(paymentInput.merchantId)
      ) {
        await client.query(
          `INSERT INTO earmark_paypal.approved_merchants (mandate_id, merchant_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [mandate.id, paymentInput.merchantId],
        );
      }

      await client.query(
        `UPDATE earmark_paypal.mandates
         SET reserved_minor = reserved_minor + $2::numeric
         WHERE id = $1`,
        [mandate.id, quote.amountMinor],
      );

      const attemptMetadata = {
        rail,
        ...(receipt.memo ? { memo: receipt.memo } : {}),
        ...(receipt.swap ? { swap: receipt.swap } : {}),
        ...(receipt.toolId
          ? {
              x402Tool: {
                toolId: receipt.toolId,
                toolName: receipt.toolName ?? receipt.toolId,
                category: receipt.category ?? null,
                dataSource: receipt.dataSource ?? null,
                summary: receipt.summary ?? null,
                decisionSummary: intent.decisionSummary ?? null,
              },
            }
          : {}),
      };

      await client.query(
        `INSERT INTO earmark_paypal.attempts
          (id, mandate_id, purchase_key, merchant_id, amount_minor, currency, state, budget_state, order_id, capture_id, create_request_id, capture_request_id, record, concordium_tx_hash, concordium_agent_id, owner_address, network, tool_id, category, request_id, policy_version)
         VALUES ($1, $2, $3, $4, $5, $6, 'RESERVED', 'RESERVED', NULL, NULL, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [
          attempt.id,
          mandate.id,
          attempt.purchaseKey,
          attempt.merchantId,
          attempt.amountMinor,
          attempt.currency,
          attempt.createRequestId,
          attempt.captureRequestId,
          JSON.stringify({
            ...attempt,
            fingerprint: fp,
            requestId,
            policyVersion: POLICY_VERSION,
            ...attemptMetadata,
          }),
          receipt.txHash,
          concordiumAgentId,
          ownerAddress,
          receipt.network,
          receipt.toolId ?? null,
          receipt.category ?? null,
          requestId,
          POLICY_VERSION,
        ],
      );

      const settledAttempt = {
        ...attempt,
        fingerprint: fp,
        requestId,
        policyVersion: POLICY_VERSION,
        ...attemptMetadata,
        state: "SUCCEEDED" as const,
        budgetState: "CONSUMED" as const,
        updatedAt: new Date().toISOString(),
      };

      const updated = await client.query<{
        consumed_minor: string;
        cap_minor: string;
      }>(
        `UPDATE earmark_paypal.mandates
         SET reserved_minor = reserved_minor - $2::numeric,
             consumed_minor = consumed_minor + $2::numeric
         WHERE id = $1
         RETURNING consumed_minor::text, cap_minor::text`,
        [mandate.id, quote.amountMinor],
      );
      if (updated.rows[0]) {
        updatedConsumedMinor = updated.rows[0].consumed_minor;
        updatedCapMinor = updated.rows[0].cap_minor;
      }

      await client.query(
        `UPDATE earmark_paypal.attempts
         SET state = 'SUCCEEDED', budget_state = 'CONSUMED', record = $2, updated_at = clock_timestamp()
         WHERE id = $1 AND mandate_id = $3`,
        [attempt.id, JSON.stringify(settledAttempt), mandate.id],
      );

      await client.query(
        `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail, owner_address)
         VALUES ($1, $2, 'PAYMENT_SETTLED', $3, $4)`,
        [
          mandate.id,
          attempt.id,
          JSON.stringify({
            rail,
            requestId,
            policyVersion: POLICY_VERSION,
            txHash: receipt.txHash,
            destination: receipt.destination,
            amountMinor: receipt.amountMinor,
            network: receipt.network,
            ...(receipt.toolId ? { toolId: receipt.toolId } : {}),
            ...(receipt.memo ? { memo: receipt.memo } : {}),
            ...(receipt.swap ? { swap: receipt.swap } : {}),
          }),
          ownerAddress,
        ],
      );

      await client.query("COMMIT");
    } catch (dbErr) {
      await client.query("ROLLBACK").catch(() => {});
      throw dbErr;
    } finally {
      client.release();
    }

    const remainingAfter = (() => {
      const diff = BigInt(updatedCapMinor) - BigInt(updatedConsumedMinor);
      return (diff > 0n ? diff : 0n).toString();
    })();

    return {
      status: 200,
      body: {
        ok: true,
        idempotentReplay: false,
        rail: receipt.rail,
        requestId,
        policyVersion: POLICY_VERSION,
        network: receipt.network,
        asset: receipt.asset,
        destination: receipt.destination,
        amountMinor: receipt.amountMinor,
        txHash: receipt.txHash,
        explorerUrl: receipt.explorerUrl,
        concordiumAgentId,
        mandateId: mandate.id,
        attemptId: attempt.id,
        consumedMinor: updatedConsumedMinor,
        capMinor: updatedCapMinor,
        remainingMinor: remainingAfter,
        fetchedAt: receipt.fetchedAt,
        ...(receipt.toolId ? { toolId: receipt.toolId } : {}),
        ...(receipt.toolName ? { toolName: receipt.toolName } : {}),
        ...(receipt.category ? { category: receipt.category } : {}),
        ...(receipt.dataSource ? { dataSource: receipt.dataSource } : {}),
        ...(receipt.summary ? { summary: receipt.summary } : {}),
        ...(receipt.liveData ? { liveData: receipt.liveData } : {}),
        ...(typeof receipt.fallbackUsed === "boolean"
          ? { fallbackUsed: receipt.fallbackUsed }
          : {}),
        ...(receipt.fallbackReason
          ? { fallbackReason: receipt.fallbackReason }
          : {}),
        ...(receipt.memo ? { memo: receipt.memo } : {}),
        ...(receipt.swap ? { swap: receipt.swap } : {}),
      },
    };
  } catch (error) {
    if (error instanceof PaymentAdapterError) {
      return {
        status: error.status,
        body: {
          error: error.code,
          ...(error.detail ? { detail: error.detail } : {}),
          policyVersion: POLICY_VERSION,
        },
      };
    }
    return {
      status: 500,
      body: {
        error: safeErrorMessage(error, "PAYMENT_EXECUTION_FAILED"),
        policyVersion: POLICY_VERSION,
      },
    };
  } finally {
    await pool?.end().catch(() => {});
  }
}
