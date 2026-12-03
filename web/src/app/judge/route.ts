import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import {
  ensureOwnerAddressColumns,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
} from "../../lib/concordium";
import {
  createSessionToken,
  JUDGE_SANDBOX_OWNER,
  sessionCookieOptions,
} from "../../lib/concordium-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 0.05 CCD (50,000 microCCD) pre-funded Testnet sandbox cap.
const JUDGE_SANDBOX_CAP_MINOR = "50000";

export async function GET(request: Request) {
  let pool: pg.Pool | undefined;
  try {
    const { agentAddress } = getPublicConcordiumAgentInfo();
    const policyAgentId = agentAddress || "concordium-agent";

    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureOwnerAddressColumns(pool);

    const latest = await pool.query<{
      id: string;
      status: string;
      cap_minor: string;
      consumed_minor: string;
    }>(
      `SELECT id::text, status, cap_minor::text, consumed_minor::text
       FROM earmark_paypal.mandates
       WHERE owner_address = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [JUDGE_SANDBOX_OWNER],
    );

    const existing = latest.rows[0];
    const remaining =
      existing && existing.status === "ACTIVE"
        ? BigInt(existing.cap_minor) - BigInt(existing.consumed_minor)
        : 0n;

    if (!existing || existing.status !== "ACTIVE" || remaining <= 0n) {
      await pool.query(
        `UPDATE earmark_paypal.mandates
         SET status = 'CLOSED'
         WHERE owner_address = $1 AND status = 'ACTIVE'`,
        [JUDGE_SANDBOX_OWNER],
      );

      const now = Date.now();
      const newMandateId = randomUUID();
      await pool.query(
        `INSERT INTO earmark_paypal.mandates
           (id, owner_id, agent_id, currency, cap_minor, per_transaction_minor, reserved_minor, consumed_minor, status, expires_at, created_at, owner_address)
         VALUES ($1, $2, $3, 'USD', $4, $5, 0, 0, 'ACTIVE', $6, $7, $8)`,
        [
          newMandateId,
          JUDGE_SANDBOX_OWNER,
          policyAgentId,
          JUDGE_SANDBOX_CAP_MINOR,
          JUDGE_SANDBOX_CAP_MINOR,
          new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
          new Date(now).toISOString(),
          JUDGE_SANDBOX_OWNER,
        ],
      );

      const merchantAddress = process.env.CONCORDIUM_MERCHANT_ADDRESS?.trim();
      if (merchantAddress && CONCORDIUM_ADDRESS_REGEX.test(merchantAddress)) {
        await pool.query(
          `INSERT INTO earmark_paypal.approved_merchants (mandate_id, merchant_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [newMandateId, merchantAddress],
        );
      }
    }

    const token = createSessionToken(JUDGE_SANDBOX_OWNER);
    const response = NextResponse.redirect(new URL("/", request.url), {
      status: 307,
      headers: { "Cache-Control": "no-store" },
    });
    response.cookies.set({
      ...sessionCookieOptions(),
      value: token,
    });
    return response;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "JUDGE_SANDBOX_INIT_FAILED";
    return Response.json(
      { error: message },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    await pool?.end().catch(() => {});
  }
}
