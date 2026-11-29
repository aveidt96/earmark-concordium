import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  decodePaymentRequiredHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import type { PaymentPayload } from "@x402/core/types";
import { z } from "zod";
import {
  buildConcordiumTxUrl,
  createConcordiumClientScheme,
  getConcordiumConfig,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
  type ConcordiumConfig,
} from "../../../../lib/concordium";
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
});

export async function POST(request: Request) {
  let pool: pg.Pool | undefined;
  try {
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
    const capMinor = parsedBody.data.capMinor ?? "1000000";
    const perTransactionMinor =
      parsedBody.data.perTransactionMinor ?? "100000";
    const allowedMerchants = parsedBody.data.allowedMerchants ?? [
      config.merchantAddress,
    ];

    // 1. Call /api/merchant/mock-402 to obtain the HTTP 402 PAYMENT-REQUIRED challenge.
    const mockUrl = new URL(
      `/api/merchant/mock-402?amount=${encodeURIComponent(amountMinor)}`,
      request.url,
    );
    const challengeRes = await fetch(mockUrl, { cache: "no-store" });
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
    const requirements = paymentRequired.accepts[0];
    if (!requirements) {
      return Response.json(
        { error: "MISSING_PAYMENT_REQUIREMENTS" },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }

    // 2. Enforce existing deterministic spending cap & merchant allowlist BEFORE signing.
    const now = Date.now();
    const ownerId = `concordium-owner-${config.sponsorAddress.slice(0, 12)}`;
    const policyAgentId = config.agentAddress;
    const actor: Principal = {
      ownerId,
      subjectId: policyAgentId,
      role: "agent",
    };

    const mandate: Mandate = {
      id: randomUUID(),
      ownerId,
      agentId: policyAgentId,
      currency: "USD",
      capMinor,
      perTransactionMinor,
      reservedMinor: "0",
      consumedMinor: "0",
      status: "ACTIVE",
      expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      createdAt: new Date(now).toISOString(),
      merchants: allowedMerchants,
    };

    const purchaseKey = `ccd-x402-${randomUUID()}`;
    const paymentInput: PaymentInput = {
      mandateId: mandate.id,
      purchaseKey,
      merchantId: requirements.payTo,
      amountMinor: requirements.amount,
      currency: "USD",
    };

    try {
      authorize(actor, mandate, paymentInput, now);
    } catch (err) {
      const code =
        err instanceof PaymentError ? err.code : "SPENDING_POLICY_REJECTED";
      return Response.json(
        { error: code },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    // 3. Sign with agent key and settle via /api/merchant/mock-402 (sponsor pays fee).
    const clientScheme = createConcordiumClientScheme(config);
    const signed = await clientScheme.createPaymentPayload(2, requirements);
    const paymentPayload: PaymentPayload = {
      x402Version: 2,
      resource: paymentRequired.resource,
      accepted: requirements,
      payload: signed.payload,
    };

    const settleRes = await fetch(mockUrl, {
      method: "POST",
      cache: "no-store",
      headers: {
        "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(paymentPayload),
      },
    });
    const settleJson = (await settleRes.json()) as {
      ok?: boolean;
      txHash?: string;
      explorerUrl?: string;
      error?: string;
      detail?: string;
    };

    if (!settleRes.ok || !settleJson.ok || !settleJson.txHash) {
      return Response.json(
        {
          error: settleJson.error || "CONCORDIUM_SETTLEMENT_FAILED",
          detail: settleJson.detail,
        },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }

    const txHash = settleJson.txHash;
    const explorerUrl =
      settleJson.explorerUrl || buildConcordiumTxUrl(txHash);
    const attempt = newAttempt(paymentInput, mandate, now);
    const fp = fingerprint(paymentInput);

    // 4. Persist mandate + settled attempt (with concordium_tx_hash and concordium_agent_id) in Neon.
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO earmark_paypal.mandates
          (id, owner_id, agent_id, currency, cap_minor, per_transaction_minor, reserved_minor, consumed_minor, status, expires_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 0, 0, $7, $8, $9)`,
        [
          mandate.id,
          mandate.ownerId,
          mandate.agentId,
          mandate.currency,
          mandate.capMinor,
          mandate.perTransactionMinor,
          mandate.status,
          mandate.expiresAt,
          mandate.createdAt,
        ],
      );
      for (const merchant of mandate.merchants) {
        await client.query(
          "INSERT INTO earmark_paypal.approved_merchants (mandate_id, merchant_id) VALUES ($1, $2)",
          [mandate.id, merchant],
        );
      }

      await client.query(
        "UPDATE earmark_paypal.mandates SET reserved_minor = $2 WHERE id = $1",
        [mandate.id, requirements.amount],
      );
      await client.query(
        `INSERT INTO earmark_paypal.attempts
          (id, mandate_id, purchase_key, merchant_id, amount_minor, currency, state, budget_state, order_id, capture_id, create_request_id, capture_request_id, record, concordium_tx_hash, concordium_agent_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'RESERVED', 'RESERVED', NULL, NULL, $7, $8, $9, $10, $11)`,
        [
          attempt.id,
          mandate.id,
          attempt.purchaseKey,
          attempt.merchantId,
          attempt.amountMinor,
          attempt.currency,
          attempt.createRequestId,
          attempt.captureRequestId,
          JSON.stringify({ ...attempt, fingerprint: fp }),
          txHash,
          config.agentId,
        ],
      );

      const settledAttempt = {
        ...attempt,
        fingerprint: fp,
        state: "SUCCEEDED" as const,
        budgetState: "CONSUMED" as const,
        updatedAt: new Date().toISOString(),
      };

      await client.query(
        "UPDATE earmark_paypal.mandates SET reserved_minor = 0, consumed_minor = $2 WHERE id = $1",
        [mandate.id, requirements.amount],
      );
      await client.query(
        `UPDATE earmark_paypal.attempts
         SET state = 'SUCCEEDED', budget_state = 'CONSUMED', record = $2, updated_at = clock_timestamp()
         WHERE id = $1 AND mandate_id = $3`,
        [attempt.id, JSON.stringify(settledAttempt), mandate.id],
      );
      await client.query(
        "INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail) VALUES ($1, $2, 'CONCORDIUM_X402_SETTLED', $3)",
        [mandate.id, attempt.id, txHash],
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
        txHash,
        explorerUrl,
        concordiumAgentId: config.agentId,
        mandateId: mandate.id,
        attemptId: attempt.id,
        amount: requirements.amount,
        consumedMinor: requirements.amount,
        capMinor: mandate.capMinor,
        asset: requirements.asset,
        payTo: requirements.payTo,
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
      txHash: string;
      explorerUrl: string;
      concordiumAgentId: string;
      createdAt: string;
    }> = [];
    try {
      pool = new pg.Pool({ connectionString: getDatabaseUrl() });
      const res = await pool.query<{
        attempt_id: string;
        mandate_id: string;
        merchant_id: string;
        amount_minor: string;
        consumed_minor: string;
        cap_minor: string;
        state: string;
        budget_state: string;
        concordium_tx_hash: string;
        concordium_agent_id: string | null;
        created_at: Date;
      }>(
        `SELECT a.id AS attempt_id, a.mandate_id, a.merchant_id, a.amount_minor::text,
                a.state, a.budget_state, a.concordium_tx_hash, a.concordium_agent_id,
                a.created_at, m.consumed_minor::text, m.cap_minor::text
         FROM earmark_paypal.attempts a
         JOIN earmark_paypal.mandates m ON m.id = a.mandate_id
         WHERE a.concordium_tx_hash IS NOT NULL
         ORDER BY a.created_at DESC
         LIMIT 10`,
      );
      settlements = res.rows.map((r) => ({
        attemptId: r.attempt_id,
        mandateId: r.mandate_id,
        merchantId: r.merchant_id,
        amountMinor: r.amount_minor,
        consumedMinor: r.consumed_minor,
        capMinor: r.cap_minor,
        state: r.state,
        budgetState: r.budget_state,
        txHash: r.concordium_tx_hash,
        explorerUrl: buildConcordiumTxUrl(r.concordium_tx_hash),
        concordiumAgentId: r.concordium_agent_id ?? concordiumAgentId,
        createdAt: r.created_at.toISOString(),
      }));
    } catch {
      // Return safe agent identity even if database is unreachable.
    }
    return Response.json(
      { ok: true, concordiumAgentId, explorerBase, settlements },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    await pool?.end().catch(() => {});
  }
}
