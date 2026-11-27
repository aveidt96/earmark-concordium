import { randomUUID } from "node:crypto";
import pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import {
  getConcordiumAccountBalanceMicroCcd,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
} from "../../../../lib/concordium";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_CAP_MINOR = 1_000_000n;
const MAX_CAP_MINOR = 999_999_999_999_999_999n;

function computeAvailableAllowance(
  capMinor: string,
  consumedMinor: string,
): string {
  const diff = BigInt(capMinor) - BigInt(consumedMinor);
  return (diff > 0n ? diff : 0n).toString();
}

function safeErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const line = error.message.split("\n")[0]?.trim() || "";
  if (!line || /postgres(ql)?:\/\//i.test(line)) return fallback;
  return line.slice(0, 120);
}

export async function GET(request: Request) {
  let pool: pg.Pool | undefined;
  try {
    const url = new URL(request.url);
    const rawUserAddress = url.searchParams.get("address")?.trim() || null;
    if (rawUserAddress && !CONCORDIUM_ADDRESS_REGEX.test(rawUserAddress)) {
      return Response.json(
        { error: "INVALID_CONCORDIUM_ADDRESS" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { concordiumAgentId, agentAddress } = getPublicConcordiumAgentInfo();

    let agentBalanceMicroCcd: string | null = null;
    let userBalanceMicroCcd: string | null = null;
    try {
      const [agentBal, userBal] = await Promise.all([
        agentAddress && CONCORDIUM_ADDRESS_REGEX.test(agentAddress)
          ? getConcordiumAccountBalanceMicroCcd(agentAddress)
          : Promise.resolve(null),
        rawUserAddress
          ? getConcordiumAccountBalanceMicroCcd(rawUserAddress)
          : Promise.resolve(null),
      ]);
      agentBalanceMicroCcd = agentBal;
      userBalanceMicroCcd = userBal;
    } catch {
      // Keep non-fatal fallback if gRPC node is temporarily unreachable.
    }

    let consumedMinor = "0";
    let capMinor = DEFAULT_CAP_MINOR.toString();
    try {
      pool = new pg.Pool({ connectionString: getDatabaseUrl() });
      const res = agentAddress
        ? await pool.query<{
            consumed_minor: string;
            cap_minor: string;
          }>(
            `SELECT consumed_minor::text, cap_minor::text
             FROM earmark_paypal.mandates
             WHERE agent_id = $1 AND status = 'ACTIVE'
             ORDER BY created_at DESC
             LIMIT 1`,
            [agentAddress],
          )
        : await pool.query<{
            consumed_minor: string;
            cap_minor: string;
          }>(
            `SELECT m.consumed_minor::text, m.cap_minor::text
             FROM earmark_paypal.attempts a
             JOIN earmark_paypal.mandates m ON m.id = a.mandate_id
             WHERE a.concordium_tx_hash IS NOT NULL
             ORDER BY a.created_at DESC
             LIMIT 1`,
          );
      if (res.rows[0]) {
        consumedMinor = res.rows[0].consumed_minor;
        capMinor = res.rows[0].cap_minor;
      }
    } catch {
      // Keep default mandate limits if DB is unavailable.
    }

    const availableAllowanceMicroCcd = computeAvailableAllowance(
      capMinor,
      consumedMinor,
    );

    return Response.json(
      {
        ok: true,
        concordiumAgentId,
        agentAddress,
        agentBalanceMicroCcd,
        userAddress: rawUserAddress,
        userBalanceMicroCcd,
        availableAllowanceMicroCcd,
        mandate: {
          consumedMinor,
          capMinor,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    await pool?.end().catch(() => {});
  }
}

export async function POST(request: Request) {
  let pool: pg.Pool | undefined;
  try {
    let body: { addMicroCcd?: unknown; txHash?: unknown };
    try {
      body = (await request.json()) as {
        addMicroCcd?: unknown;
        txHash?: unknown;
      };
    } catch {
      return Response.json(
        { error: "INVALID_JSON" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const rawAdd =
      typeof body.addMicroCcd === "string" ? body.addMicroCcd.trim() : "";
    if (!/^\d+$/.test(rawAdd) || BigInt(rawAdd) <= 0n) {
      return Response.json(
        { error: "INVALID_ADD_MICRO_CCD" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const addMicroCcd = BigInt(rawAdd);
    const txHash =
      typeof body.txHash === "string" && body.txHash.trim().length > 0
        ? body.txHash.trim().slice(0, 128)
        : undefined;

    const { agentAddress } = getPublicConcordiumAgentInfo();
    const policyAgentId = agentAddress || "concordium-agent";

    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    const latest = agentAddress
      ? await pool.query<{
          owner_id: string;
          consumed_minor: string;
          cap_minor: string;
        }>(
          `SELECT owner_id, consumed_minor::text, cap_minor::text
           FROM earmark_paypal.mandates
           WHERE agent_id = $1 AND status = 'ACTIVE'
           ORDER BY created_at DESC
           LIMIT 1`,
          [agentAddress],
        )
      : await pool.query<{
          owner_id: string;
          consumed_minor: string;
          cap_minor: string;
        }>(
          `SELECT m.owner_id, m.consumed_minor::text, m.cap_minor::text
           FROM earmark_paypal.attempts a
           JOIN earmark_paypal.mandates m ON m.id = a.mandate_id
           WHERE a.concordium_tx_hash IS NOT NULL
           ORDER BY a.created_at DESC
           LIMIT 1`,
        );

    const existing = latest.rows[0];
    const currentAvailable = existing
      ? BigInt(
          computeAvailableAllowance(existing.cap_minor, existing.consumed_minor),
        )
      : DEFAULT_CAP_MINOR;
    const newCapMinor = currentAvailable + addMicroCcd;
    if (newCapMinor > MAX_CAP_MINOR) {
      return Response.json(
        { error: "ALLOWANCE_CAP_EXCEEDED" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    // earmark_paypal.mandates has an immutability trigger (protect_mandate) that
    // forbids modifying cap_minor on existing rows, so funding appends a new ACTIVE
    // mandate carrying forward currentAvailable + addMicroCcd.
    const now = Date.now();
    const ownerId =
      existing?.owner_id || `concordium-owner-${policyAgentId.slice(0, 12)}`;
    const perTransactionMinor =
      newCapMinor > 100_000n ? "100000" : newCapMinor.toString();

    const inserted = await pool.query<{
      consumed_minor: string;
      cap_minor: string;
    }>(
      `INSERT INTO earmark_paypal.mandates
         (id, owner_id, agent_id, currency, cap_minor, per_transaction_minor, reserved_minor, consumed_minor, status, expires_at, created_at)
       VALUES ($1, $2, $3, 'USD', $4, $5, 0, 0, 'ACTIVE', $6, $7)
       RETURNING consumed_minor::text, cap_minor::text`,
      [
        randomUUID(),
        ownerId,
        policyAgentId,
        newCapMinor.toString(),
        perTransactionMinor,
        new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
        new Date(now).toISOString(),
      ],
    );

    const row = inserted.rows[0];
    if (!row) {
      return Response.json(
        { error: "MANDATE_INSERT_FAILED" },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      );
    }

    const consumedMinor = row.consumed_minor;
    const capMinor = row.cap_minor;
    const availableAllowanceMicroCcd = computeAvailableAllowance(
      capMinor,
      consumedMinor,
    );

    return Response.json(
      {
        ok: true,
        consumedMinor,
        capMinor,
        availableAllowanceMicroCcd,
        ...(txHash ? { txHash } : {}),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      { error: safeErrorMessage(error, "BALANCE_UPDATE_ERROR") },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    await pool?.end().catch(() => {});
  }
}
