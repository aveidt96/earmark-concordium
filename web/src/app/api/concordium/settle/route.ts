import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import pg from "pg";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import { z } from "zod";
import {
  ensureOwnerAddressColumns,
  getConcordiumConfig,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
  type ConcordiumConfig,
} from "../../../../lib/concordium";
import { getAuthenticatedOwnerAddress } from "../../../../lib/concordium-session";
import {
  buildMultichainTxUrl,
  createMultichainX402Router,
  getMultichainRailsStatus,
} from "../../../../lib/x402-router";
import {
  getX402Tool,
  type X402ToolDefinition,
} from "../../../../lib/x402-tools";
import { GET as toolMerchantGet } from "../../merchant/tools/[toolId]/route";
import {
  PaymentError,
  fingerprint,
  minorSchema,
  newAttempt,
  type Mandate,
  type PaymentInput,
  type Principal,
} from "../../../../server/paypal/domain";
import { authorize } from "../../../../server/paypal/policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const settleBodySchema = z.strictObject({
  amountMinor: minorSchema.optional(),
  capMinor: minorSchema.optional(),
  perTransactionMinor: minorSchema.optional(),
  allowedMerchants: z.array(z.string().min(1).max(120)).min(1).optional(),
  merchantUrl: z.string().url().max(2048).optional(),
  toolId: z.string().min(1).max(64).optional(),
  category: z.string().min(1).max(64).optional(),
  allowedCategories: z.array(z.string().min(1).max(64)).min(1).optional(),
  decisionSummary: z.string().min(1).max(500).optional(),
});

export async function POST(request: Request) {
  let pool: pg.Pool | undefined;
  try {
    const ownerAddress = await getAuthenticatedOwnerAddress();
    if (!ownerAddress) {
      return Response.json(
        { error: "UNAUTHORIZED" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    const rawText = await request.text();
    const parsedBody = rawText.trim()
      ? settleBodySchema.safeParse(JSON.parse(rawText))
      : { success: true as const, data: {} };
    if (!parsedBody.success) {
      return Response.json(
        { error: "INVALID_SETTLE_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    let config: ConcordiumConfig;
    try {
      config = getConcordiumConfig();
    } catch (configErr) {
      const code =
        configErr instanceof Error
          ? configErr.message
          : "INVALID_CONCORDIUM_CONFIG";
      return Response.json(
        { error: code },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    const amountMinor = parsedBody.data.amountMinor ?? "1000";

    // 1. Load authenticated owner_address's active mandate from Neon.
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureOwnerAddressColumns(pool);

    const mandateRes = await pool.query<{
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
       ORDER BY created_at DESC
       LIMIT 1`,
      [ownerAddress],
    );

    const mandateRow = mandateRes.rows[0];
    if (!mandateRow) {
      return Response.json(
        { error: "BUDGET_EXHAUSTED" },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const merchantRes = await pool.query<{ merchant_id: string }>(
      `SELECT merchant_id
       FROM earmark_paypal.approved_merchants
       WHERE mandate_id = $1`,
      [mandateRow.id],
    );
    const dbMerchants = merchantRes.rows.map((r) => r.merchant_id);
    const allowedMerchants =
      parsedBody.data.allowedMerchants ??
      (dbMerchants.length > 0 ? dbMerchants : [config.merchantAddress]);

    // 2. Call merchant endpoint (defaults to /api/merchant/mock-402 on Concordium, or /api/merchant/tools/[toolId] when toolId is specified) for HTTP 402 challenge.
    let selectedTool: X402ToolDefinition | null = null;
    if (parsedBody.data.toolId) {
      selectedTool = getX402Tool(parsedBody.data.toolId);
      if (!selectedTool) {
        return Response.json(
          { error: "UNKNOWN_X402_TOOL", toolId: parsedBody.data.toolId },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
    }
    const effectiveCategory =
      selectedTool?.category ?? parsedBody.data.category ?? null;
    const effectiveAmountMinor = selectedTool
      ? selectedTool.priceMicroCcd
      : amountMinor;

    let targetUrl: URL;
    if (selectedTool) {
      targetUrl = new URL(
        `/api/merchant/tools/${encodeURIComponent(selectedTool.id)}`,
        request.url,
      );
    } else if (parsedBody.data.merchantUrl) {
      targetUrl = new URL(parsedBody.data.merchantUrl);
      if (targetUrl.protocol !== "https:") {
        return Response.json(
          { error: "MERCHANT_URL_HTTPS_REQUIRED" },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
    } else {
      targetUrl = new URL(
        `/api/merchant/mock-402?amount=${encodeURIComponent(effectiveAmountMinor)}`,
        request.url,
      );
    }

    const fetchMerchantEndpoint = async (headers?: Record<string, string>) => {
      if (selectedTool) {
        const subReq = new NextRequest(targetUrl, {
          method: "GET",
          ...(headers ? { headers } : {}),
        });
        return toolMerchantGet(subReq, {
          params: Promise.resolve({ toolId: selectedTool.id }),
        });
      }
      return fetch(targetUrl, {
        method: "GET",
        cache: "no-store",
        ...(headers ? { headers } : {}),
      });
    };

    const challengeRes = await fetchMerchantEndpoint();
    if (challengeRes.status !== 402) {
      return Response.json(
        { error: "EXPECTED_HTTP_402_CHALLENGE", status: challengeRes.status },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }

    const paymentRequiredHeader = challengeRes.headers.get("payment-required");
    if (!paymentRequiredHeader) {
      return Response.json(
        { error: "MISSING_PAYMENT_REQUIRED_HEADER" },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }

    const paymentRequired = decodePaymentRequiredHeader(paymentRequiredHeader);
    const router = createMultichainX402Router(config);

    let selected: ReturnType<typeof router.selectRequirements>;
    try {
      selected = router.selectRequirements(paymentRequired);
    } catch (selectErr) {
      const code =
        selectErr instanceof Error
          ? selectErr.message
          : "UNSUPPORTED_X402_NETWORK";
      return Response.json(
        { error: code },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    const { requirements, adapter } = selected;

    // 3. Enforce deterministic spending cap & merchant allowlist against owner_address's active mandate BEFORE signing.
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

    const purchaseKey = `x402-${randomUUID()}`;
    const paymentInput: PaymentInput = {
      mandateId: mandate.id,
      purchaseKey,
      merchantId: requirements.payTo,
      amountMinor: requirements.amount,
      currency: mandate.currency,
    };

    const recordBlockedAudit = async (reasonCode: string) => {
      const detail = JSON.stringify({
        toolId: selectedTool?.id ?? null,
        toolName: selectedTool?.name ?? null,
        category: effectiveCategory,
        amountMinor: requirements.amount,
        merchantId: requirements.payTo,
        network: requirements.network,
        reason: reasonCode,
        decisionSummary:
          parsedBody.data.decisionSummary ??
          `Blocked before x402 signing by deterministic policy (${reasonCode}).`,
      });
      await pool
        .query(
          `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail, owner_address)
           VALUES ($1, NULL, 'CONCORDIUM_X402_BLOCKED', $2, $3)`,
          [mandate.id, detail, ownerAddress],
        )
        .catch(() => {});
    };

    const remainingBeforeAttempt = (() => {
      try {
        const diff =
          BigInt(mandate.capMinor) -
          BigInt(mandate.consumedMinor) -
          BigInt(mandate.reservedMinor);
        return (diff > 0n ? diff : 0n).toString();
      } catch {
        return "0";
      }
    })();

    if (
      effectiveCategory &&
      parsedBody.data.allowedCategories &&
      !parsedBody.data.allowedCategories.includes(effectiveCategory)
    ) {
      await recordBlockedAudit("CATEGORY_NOT_ALLOWED");
      return Response.json(
        {
          error: "CATEGORY_NOT_ALLOWED",
          toolId: selectedTool?.id ?? null,
          category: effectiveCategory,
          network: requirements.network,
          mandateId: mandate.id,
          amountMinor: requirements.amount,
          consumedMinor: mandate.consumedMinor,
          capMinor: mandate.capMinor,
          remainingMinor: remainingBeforeAttempt,
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    try {
      authorize(actor, mandate, paymentInput, now);
    } catch (err) {
      const code =
        err instanceof PaymentError ? err.code : "SPENDING_POLICY_REJECTED";
      await recordBlockedAudit(code);
      return Response.json(
        {
          error: code,
          toolId: selectedTool?.id ?? null,
          category: effectiveCategory,
          network: requirements.network,
          mandateId: mandate.id,
          amountMinor: requirements.amount,
          consumedMinor: mandate.consumedMinor,
          capMinor: mandate.capMinor,
          remainingMinor: remainingBeforeAttempt,
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    // 4. Sign via multichain x402 router (Concordium primary, optional EVM secondary) and settle.
    const paymentPayload = await router.signPaymentPayload(
      paymentRequired,
      requirements,
    );

    const settleRes = selectedTool
      ? await toolMerchantGet(
          new NextRequest(targetUrl, {
            method: "GET",
            headers: {
              "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(paymentPayload),
            },
          }),
          { params: Promise.resolve({ toolId: selectedTool.id }) },
        )
      : await fetch(targetUrl, {
          method: "POST",
          cache: "no-store",
          headers: {
            "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(paymentPayload),
          },
        });
    const settleJson = (await settleRes.json().catch(() => ({}))) as {
      ok?: boolean;
      txHash?: string;
      transaction?: string;
      explorerUrl?: string;
      error?: string;
      detail?: string;
      toolId?: string;
      toolName?: string;
      category?: string;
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
      return Response.json(
        {
          error: settleJson.error || "X402_SETTLEMENT_FAILED",
          detail: settleJson.detail,
        },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }

    const network = requirements.network || "concordium-testnet";
    const explorerUrl =
      settleJson.explorerUrl || router.buildExplorerUrl(txHash, network);
    const attempt = newAttempt(paymentInput, mandate, now);
    const fp = fingerprint(paymentInput);

    // 5. Deduct spend from owner_address's active mandate and record settled attempt in Neon.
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

      if (!dbMerchants.includes(requirements.payTo)) {
        await client.query(
          `INSERT INTO earmark_paypal.approved_merchants (mandate_id, merchant_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [mandate.id, requirements.payTo],
        );
      }

      await client.query(
        `UPDATE earmark_paypal.mandates
         SET reserved_minor = reserved_minor + $2::numeric
         WHERE id = $1`,
        [mandate.id, requirements.amount],
      );
      const toolMeta = selectedTool
        ? {
            toolId: selectedTool.id,
            toolName: selectedTool.name,
            category: selectedTool.category,
            dataSource: settleJson.dataSource ?? selectedTool.dataSourceLabel,
            summary: settleJson.summary ?? null,
            decisionSummary: parsedBody.data.decisionSummary ?? null,
          }
        : effectiveCategory
          ? {
              category: effectiveCategory,
              decisionSummary: parsedBody.data.decisionSummary ?? null,
            }
          : null;

      await client.query(
        `INSERT INTO earmark_paypal.attempts
          (id, mandate_id, purchase_key, merchant_id, amount_minor, currency, state, budget_state, order_id, capture_id, create_request_id, capture_request_id, record, concordium_tx_hash, concordium_agent_id, owner_address, network, tool_id, category)
         VALUES ($1, $2, $3, $4, $5, $6, 'RESERVED', 'RESERVED', NULL, NULL, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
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
            ...(toolMeta ? { x402Tool: toolMeta } : {}),
          }),
          txHash,
          config.agentId,
          ownerAddress,
          network,
          selectedTool?.id ?? null,
          effectiveCategory,
        ],
      );

      const settledAttempt = {
        ...attempt,
        fingerprint: fp,
        ...(toolMeta ? { x402Tool: toolMeta } : {}),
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
        [mandate.id, requirements.amount],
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
         VALUES ($1, $2, 'CONCORDIUM_X402_SETTLED', $3, $4)`,
        [mandate.id, attempt.id, txHash, ownerAddress],
      );
      await client.query("COMMIT");
    } catch (dbErr) {
      await client.query("ROLLBACK").catch(() => {});
      throw dbErr;
    } finally {
      client.release();
    }

    return Response.json(
      {
        ok: true,
        rail: adapter.rail,
        network,
        txHash,
        explorerUrl,
        concordiumAgentId: config.agentId,
        mandateId: mandate.id,
        attemptId: attempt.id,
        amount: requirements.amount,
        consumedMinor: updatedConsumedMinor,
        capMinor: updatedCapMinor,
        asset: requirements.asset,
        payTo: requirements.payTo,
        ...(selectedTool
          ? {
              toolId: selectedTool.id,
              toolName: selectedTool.name,
              dataSource: settleJson.dataSource ?? selectedTool.dataSourceLabel,
            }
          : {}),
        ...(effectiveCategory ? { category: effectiveCategory } : {}),
        ...(parsedBody.data.decisionSummary
          ? { decisionSummary: parsedBody.data.decisionSummary }
          : {}),
        ...(settleJson.fetchedAt ? { fetchedAt: settleJson.fetchedAt } : {}),
        ...(typeof settleJson.fallbackUsed === "boolean"
          ? { fallbackUsed: settleJson.fallbackUsed }
          : {}),
        ...(settleJson.summary ? { summary: settleJson.summary } : {}),
        ...(settleJson.liveData ? { liveData: settleJson.liveData } : {}),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "CONCORDIUM_SETTLE_ERROR";
    return Response.json(
      { error: message },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    await pool?.end().catch(() => {});
  }
}

export async function GET() {
  let pool: pg.Pool | undefined;
  try {
    const { concordiumAgentId, explorerBase } = getPublicConcordiumAgentInfo();
    let settlements: Array<{
      attemptId: string;
      mandateId: string;
      merchantId: string;
      amountMinor: string;
      consumedMinor: string;
      capMinor: string;
      state: string;
      budgetState: string;
      network: string;
      toolId?: string;
      category?: string;
      txHash: string;
      explorerUrl: string;
      concordiumAgentId: string;
      createdAt: string;
    }> = [];
    try {
      pool = new pg.Pool({ connectionString: getDatabaseUrl() });
      await ensureOwnerAddressColumns(pool);
      const res = await pool.query<{
        attempt_id: string;
        mandate_id: string;
        merchant_id: string;
        amount_minor: string;
        consumed_minor: string;
        cap_minor: string;
        state: string;
        budget_state: string;
        network: string | null;
        tool_id: string | null;
        category: string | null;
        concordium_tx_hash: string;
        concordium_agent_id: string | null;
        created_at: Date;
      }>(
        `SELECT a.id AS attempt_id, a.mandate_id, a.merchant_id, a.amount_minor::text,
                a.state, a.budget_state, a.network, a.tool_id, a.category,
                a.concordium_tx_hash, a.concordium_agent_id,
                a.created_at, m.consumed_minor::text, m.cap_minor::text
         FROM earmark_paypal.attempts a
         JOIN earmark_paypal.mandates m ON m.id = a.mandate_id
         WHERE a.concordium_tx_hash IS NOT NULL
         ORDER BY a.created_at DESC
         LIMIT 10`,
      );
      settlements = res.rows.map((r) => {
        const network = r.network || "concordium-testnet";
        return {
          attemptId: r.attempt_id,
          mandateId: r.mandate_id,
          merchantId: r.merchant_id,
          amountMinor: r.amount_minor,
          consumedMinor: r.consumed_minor,
          capMinor: r.cap_minor,
          state: r.state,
          budgetState: r.budget_state,
          network,
          ...(r.tool_id ? { toolId: r.tool_id } : {}),
          ...(r.category ? { category: r.category } : {}),
          txHash: r.concordium_tx_hash,
          explorerUrl: buildMultichainTxUrl(r.concordium_tx_hash, network),
          concordiumAgentId: r.concordium_agent_id ?? concordiumAgentId,
          createdAt: r.created_at.toISOString(),
        };
      });
    } catch {
      // Return safe agent identity even if database is unreachable.
    }
    return Response.json(
      {
        ok: true,
        concordiumAgentId,
        explorerBase,
        rails: getMultichainRailsStatus(),
        settlements,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    await pool?.end().catch(() => {});
  }
}
