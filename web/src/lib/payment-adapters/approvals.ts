import "server-only";
import { randomUUID, timingSafeEqual } from "node:crypto";
import pg from "pg";
import {
  getAuthenticatedSessionClaims,
  JUDGE_SANDBOX_OWNER,
  verifySessionTokenClaims,
  type SessionScope,
} from "../concordium-session";

export const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000;

export type ApprovalStatus =
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "EXPIRED"
  | "EXECUTED";

export interface PaymentApprovalRecord {
  id: string;
  requestId: string;
  mandateId: string;
  ownerAddress: string;
  rail: string;
  currency: string;
  amountMinor: string;
  destination: string;
  intentPayload: Record<string, unknown>;
  status: ApprovalStatus;
  reason: string | null;
  decisionNote: string | null;
  expiresAt: string;
  decidedAt: string | null;
  txHash: string | null;
  createdAt: string;
}

interface PaymentApprovalRow {
  id: string;
  request_id: string;
  mandate_id: string;
  owner_address: string;
  rail: string;
  currency: string;
  amount_minor: string;
  destination: string;
  intent_payload: Record<string, unknown>;
  status: ApprovalStatus;
  reason: string | null;
  decision_note: string | null;
  expires_at: Date;
  decided_at: Date | null;
  tx_hash: string | null;
  created_at: Date;
}

let approvalsSchemaReady: Promise<void> | null = null;

export function ensureApprovalsTable(pool: pg.Pool): Promise<void> {
  if (!approvalsSchemaReady) {
    approvalsSchemaReady = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS earmark_paypal.payment_approvals (
          id uuid PRIMARY KEY,
          request_id text NOT NULL UNIQUE,
          mandate_id text NOT NULL,
          owner_address text NOT NULL,
          rail text NOT NULL,
          currency text NOT NULL,
          amount_minor text NOT NULL,
          destination text NOT NULL,
          intent_payload jsonb NOT NULL,
          status text NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'EXECUTED')),
          reason text,
          decision_note text,
          expires_at timestamptz NOT NULL,
          decided_at timestamptz,
          tx_hash text,
          created_at timestamptz NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS payment_approvals_owner_status_created_idx
        ON earmark_paypal.payment_approvals (owner_address, status, created_at DESC)
      `);
    })().catch((err) => {
      approvalsSchemaReady = null;
      throw err;
    });
  }
  return approvalsSchemaReady;
}

export function resolveStepUpThresholdMinor(): bigint | null {
  const raw = process.env.EARMARK_STEP_UP_THRESHOLD_MINOR?.trim();
  if (!raw || !/^[1-9][0-9]{0,17}$/.test(raw)) {
    return null;
  }
  return BigInt(raw);
}

function mapApprovalRow(row: PaymentApprovalRow): PaymentApprovalRecord {
  return {
    id: row.id,
    requestId: row.request_id,
    mandateId: row.mandate_id,
    ownerAddress: row.owner_address,
    rail: row.rail,
    currency: row.currency,
    amountMinor: row.amount_minor,
    destination: row.destination,
    intentPayload: row.intent_payload,
    status: row.status,
    reason: row.reason,
    decisionNote: row.decision_note,
    expiresAt: row.expires_at.toISOString(),
    decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
    txHash: row.tx_hash,
    createdAt: row.created_at.toISOString(),
  };
}

export async function expireStaleApprovals(
  queryable: Pick<pg.Pool, "query">,
  ownerAddress: string,
): Promise<number> {
  const res = await queryable.query(
    `UPDATE earmark_paypal.payment_approvals
     SET status = 'EXPIRED',
         decided_at = COALESCE(decided_at, NOW())
     WHERE owner_address = $1
       AND status = 'PENDING'
       AND expires_at <= NOW()`,
    [ownerAddress],
  );
  return res.rowCount ?? 0;
}

export async function createOrGetPendingApproval(
  pool: pg.Pool,
  params: {
    requestId: string;
    mandateId: string;
    ownerAddress: string;
    rail: string;
    currency: string;
    amountMinor: string;
    destination: string;
    intentPayload: Record<string, unknown>;
    reason: string;
    ttlMs?: number;
  },
): Promise<{ approval: PaymentApprovalRecord; created: boolean }> {
  await ensureApprovalsTable(pool);
  await expireStaleApprovals(pool, params.ownerAddress);

  const existing = await pool.query<PaymentApprovalRow>(
    `SELECT id::text, request_id, mandate_id, owner_address, rail, currency,
            amount_minor, destination, intent_payload, status, reason,
            decision_note, expires_at, decided_at, tx_hash, created_at
     FROM earmark_paypal.payment_approvals
     WHERE request_id = $1 AND owner_address = $2
     LIMIT 1`,
    [params.requestId, params.ownerAddress],
  );
  if (existing.rows[0]) {
    return { approval: mapApprovalRow(existing.rows[0]), created: false };
  }

  const approvalId = randomUUID();
  const expiresAtIso = new Date(
    Date.now() + (params.ttlMs ?? DEFAULT_APPROVAL_TTL_MS),
  ).toISOString();

  try {
    const inserted = await pool.query<PaymentApprovalRow>(
      `INSERT INTO earmark_paypal.payment_approvals
         (id, request_id, mandate_id, owner_address, rail, currency,
          amount_minor, destination, intent_payload, status, reason, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, 'PENDING', $10, $11)
       RETURNING id::text, request_id, mandate_id, owner_address, rail, currency,
                 amount_minor, destination, intent_payload, status, reason,
                 decision_note, expires_at, decided_at, tx_hash, created_at`,
      [
        approvalId,
        params.requestId,
        params.mandateId,
        params.ownerAddress,
        params.rail,
        params.currency,
        params.amountMinor,
        params.destination,
        JSON.stringify(params.intentPayload),
        params.reason,
        expiresAtIso,
      ],
    );
    if (inserted.rows[0]) {
      return { approval: mapApprovalRow(inserted.rows[0]), created: true };
    }
  } catch (err) {
    const pgCode =
      typeof err === "object" && err !== null && "code" in err
        ? String((err as { code?: unknown }).code)
        : "";
    if (pgCode === "23505") {
      const winner = await pool.query<PaymentApprovalRow>(
        `SELECT id::text, request_id, mandate_id, owner_address, rail, currency,
                amount_minor, destination, intent_payload, status, reason,
                decision_note, expires_at, decided_at, tx_hash, created_at
         FROM earmark_paypal.payment_approvals
         WHERE request_id = $1 AND owner_address = $2
         LIMIT 1`,
        [params.requestId, params.ownerAddress],
      );
      if (winner.rows[0]) {
        return { approval: mapApprovalRow(winner.rows[0]), created: false };
      }
    }
    throw err;
  }

  throw new Error("APPROVAL_CREATE_FAILED");
}

export async function listOwnerApprovals(
  pool: pg.Pool,
  ownerAddress: string,
  filter: "PENDING" | "ALL" = "ALL",
  limit = 50,
): Promise<PaymentApprovalRecord[]> {
  await ensureApprovalsTable(pool);
  await expireStaleApprovals(pool, ownerAddress);

  const clampedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const res =
    filter === "PENDING"
      ? await pool.query<PaymentApprovalRow>(
          `SELECT id::text, request_id, mandate_id, owner_address, rail, currency,
                  amount_minor, destination, intent_payload, status, reason,
                  decision_note, expires_at, decided_at, tx_hash, created_at
           FROM earmark_paypal.payment_approvals
           WHERE owner_address = $1 AND status = 'PENDING'
           ORDER BY created_at DESC
           LIMIT $2`,
          [ownerAddress, clampedLimit],
        )
      : await pool.query<PaymentApprovalRow>(
          `SELECT id::text, request_id, mandate_id, owner_address, rail, currency,
                  amount_minor, destination, intent_payload, status, reason,
                  decision_note, expires_at, decided_at, tx_hash, created_at
           FROM earmark_paypal.payment_approvals
           WHERE owner_address = $1
           ORDER BY created_at DESC
           LIMIT $2`,
          [ownerAddress, clampedLimit],
        );

  return res.rows.map(mapApprovalRow);
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export interface OperatorSessionClaims {
  ownerAddress: string;
  scope: SessionScope;
  authMethod: "cookie" | "bearer-session" | "api-key";
}

export async function resolveOperatorSessionClaims(
  request: Request,
): Promise<OperatorSessionClaims | null> {
  const cookieClaims = await getAuthenticatedSessionClaims();
  if (cookieClaims) {
    return {
      ownerAddress: cookieClaims.ownerAddress,
      scope: cookieClaims.scope,
      authMethod: "cookie",
    };
  }

  const authHeader = request.headers.get("authorization")?.trim() ?? "";
  if (!/^Bearer\s+/i.test(authHeader)) {
    return null;
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;

  const sessionClaims = verifySessionTokenClaims(token);
  if (sessionClaims) {
    return {
      ownerAddress: sessionClaims.ownerAddress,
      scope: sessionClaims.scope,
      authMethod: "bearer-session",
    };
  }

  const configuredApiKey = process.env.EARMARK_MCP_API_KEY?.trim();
  if (configuredApiKey && safeEqualStrings(token, configuredApiKey)) {
    return {
      ownerAddress:
        process.env.EARMARK_MCP_OWNER_ADDRESS?.trim() || JUDGE_SANDBOX_OWNER,
      scope: "mcp-agent",
      authMethod: "api-key",
    };
  }

  return null;
}

export async function resolveOperatorOwnerAddress(
  request: Request,
): Promise<string | null> {
  const claims = await resolveOperatorSessionClaims(request);
  return claims?.ownerAddress ?? null;
}
