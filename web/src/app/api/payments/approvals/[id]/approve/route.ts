import pg from "pg";
import {
  ensureOwnerAddressColumns,
  getDatabaseUrl,
} from "../../../../../../lib/concordium";
import { isJudgeSandbox } from "../../../../../../lib/concordium-session";
import { POLICY_VERSION } from "../../../../../../lib/concordium-settle-engine";
import {
  ensureApprovalsTable,
  resolveOperatorSessionClaims,
} from "../../../../../../lib/payment-adapters/approvals";
import { executeUnifiedPayment } from "../../../../../../lib/payment-adapters/executor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await resolveOperatorSessionClaims(request);
  if (!session) {
    return Response.json(
      { error: "UNAUTHORIZED", policyVersion: POLICY_VERSION },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (session.scope === "mcp-agent") {
    return Response.json(
      {
        error: "MCP_TOKEN_CANNOT_APPROVE",
        detail:
          "Scoped mcp-agent tokens cannot approve Step-Up payment requests. Sign in as a human operator.",
        policyVersion: POLICY_VERSION,
      },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const ownerAddress = session.ownerAddress;

  if (
    isJudgeSandbox(ownerAddress) &&
    process.env.ALLOW_JUDGE_APPROVALS !== "true"
  ) {
    return Response.json(
      {
        error: "JUDGE_SANDBOX_READ_ONLY",
        detail:
          "Operator approval mutations are disabled in read-only Judge Sandbox mode.",
        policyVersion: POLICY_VERSION,
      },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { id } = await context.params;
  if (!id || !UUID_REGEX.test(id)) {
    return Response.json(
      { error: "INVALID_APPROVAL_ID", policyVersion: POLICY_VERSION },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  let decisionNote: string | null = null;
  try {
    const text = await request.text();
    if (text.trim()) {
      const body = JSON.parse(text) as { note?: unknown };
      if (typeof body?.note === "string" && body.note.trim()) {
        decisionNote = body.note.trim().slice(0, 500);
      }
    }
  } catch {
    return Response.json(
      { error: "INVALID_JSON", policyVersion: POLICY_VERSION },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  let pool: pg.Pool | undefined;
  let client: pg.PoolClient | undefined;
  let lockedApproval: {
    id: string;
    request_id: string;
    mandate_id: string;
    rail: string;
    currency: string;
    amount_minor: string;
    destination: string;
    intent_payload: Record<string, unknown>;
  } | null = null;

  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureOwnerAddressColumns(pool);
    await ensureApprovalsTable(pool);

    client = await pool.connect();
    await client.query("BEGIN");

    const rowRes = await client.query<{
      id: string;
      request_id: string;
      mandate_id: string;
      owner_address: string;
      rail: string;
      currency: string;
      amount_minor: string;
      destination: string;
      intent_payload: Record<string, unknown>;
      status: string;
      expires_at: Date;
      tx_hash: string | null;
      is_expired: boolean;
    }>(
      `SELECT id::text, request_id, mandate_id, owner_address, rail, currency,
              amount_minor, destination, intent_payload, status, expires_at,
              tx_hash, (expires_at <= NOW()) AS is_expired
       FROM earmark_paypal.payment_approvals
       WHERE id = $1 AND owner_address = $2
       FOR UPDATE`,
      [id, ownerAddress],
    );

    const row = rowRes.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return Response.json(
        { error: "APPROVAL_NOT_FOUND", policyVersion: POLICY_VERSION },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (row.status === "PENDING" && row.is_expired) {
      await client.query(
        `UPDATE earmark_paypal.payment_approvals
         SET status = 'EXPIRED', decided_at = NOW()
         WHERE id = $1`,
        [row.id],
      );
      await client.query("COMMIT");
      return Response.json(
        {
          error: "APPROVAL_EXPIRED",
          approvalId: row.id,
          requestId: row.request_id,
          status: "EXPIRED",
          policyVersion: POLICY_VERSION,
        },
        { status: 410, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (row.status !== "PENDING") {
      await client.query("ROLLBACK");
      return Response.json(
        {
          error: "APPROVAL_NOT_PENDING",
          approvalId: row.id,
          requestId: row.request_id,
          status: row.status,
          ...(row.tx_hash ? { txHash: row.tx_hash } : {}),
          policyVersion: POLICY_VERSION,
        },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }

    // Mark APPROVED inside the transaction to prevent concurrent double-approval
    // without holding a DB lock during external blockchain settlement.
    await client.query(
      `UPDATE earmark_paypal.payment_approvals
       SET status = 'APPROVED', decided_at = NOW(), decision_note = $2
       WHERE id = $1`,
      [row.id, decisionNote],
    );
    await client.query("COMMIT");

    lockedApproval = {
      id: row.id,
      request_id: row.request_id,
      mandate_id: row.mandate_id,
      rail: row.rail,
      currency: row.currency,
      amount_minor: row.amount_minor,
      destination: row.destination,
      intent_payload: row.intent_payload,
    };
  } catch (error) {
    if (client) {
      await client.query("ROLLBACK").catch(() => {});
    }
    const message =
      error instanceof Error && !/postgres(ql)?:\/\//i.test(error.message)
        ? error.message.slice(0, 120)
        : "APPROVAL_GRANT_FAILED";
    return Response.json(
      { error: message, policyVersion: POLICY_VERSION },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    client?.release();
  }

  try {
    const execution = await executeUnifiedPayment({
      ownerAddress,
      requestUrl: request.url,
      rawBody: lockedApproval.intent_payload,
      headerRequestId: lockedApproval.request_id,
      approvedApprovalId: lockedApproval.id,
    });

    const txHash =
      typeof execution.body.txHash === "string" ? execution.body.txHash : null;

    if (execution.status === 200 && txHash) {
      await pool.query(
        `UPDATE earmark_paypal.payment_approvals
         SET status = 'EXECUTED', tx_hash = $2, decided_at = NOW()
         WHERE id = $1`,
        [lockedApproval.id, txHash],
      );

      await pool
        .query(
          `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail, owner_address)
           VALUES ($1, NULL, 'PAYMENT_APPROVAL_GRANTED', $2, $3)`,
          [
            lockedApproval.mandate_id,
            JSON.stringify({
              approvalId: lockedApproval.id,
              requestId: lockedApproval.request_id,
              rail: lockedApproval.rail,
              currency: lockedApproval.currency,
              amountMinor: lockedApproval.amount_minor,
              destination: lockedApproval.destination,
              txHash,
              decisionNote,
              policyVersion: POLICY_VERSION,
              oversight: "eu-ai-act-article-14",
            }),
            ownerAddress,
          ],
        )
        .catch(() => {});

      return Response.json(
        {
          ok: true,
          status: "EXECUTED",
          approvalId: lockedApproval.id,
          requestId: lockedApproval.request_id,
          decisionNote,
          policyVersion: POLICY_VERSION,
          payment: execution.body,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    return Response.json(
      {
        ok: false,
        status: "APPROVED",
        approvalId: lockedApproval.id,
        requestId: lockedApproval.request_id,
        policyVersion: POLICY_VERSION,
        payment: execution.body,
      },
      { status: execution.status, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    await pool?.end().catch(() => {});
  }
}
