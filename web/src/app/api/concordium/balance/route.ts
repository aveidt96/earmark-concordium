import pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import {
  getConcordiumAccountBalanceMicroCcd,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
} from "../../../../lib/concordium";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function computeAvailableAllowance(
  capMinor: string,
  consumedMinor: string,
): string {
  const diff = BigInt(capMinor) - BigInt(consumedMinor);
  return (diff > 0n ? diff : 0n).toString();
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
    let capMinor = "1000000";
    try {
      pool = new pg.Pool({ connectionString: getDatabaseUrl() });
      const res = await pool.query<{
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

    const txHash =
      typeof body.txHash === "string" && body.txHash.trim().length > 0
        ? body.txHash.trim().slice(0, 128)
        : undefined;

    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    let mandateId: string | null = null;

    const latestConcordium = await pool.query<{ id: string }>(
      `SELECT m.id
       FROM earmark_paypal.attempts a
       JOIN earmark_paypal.mandates m ON m.id = a.mandate_id
       WHERE a.concordium_tx_hash IS NOT NULL
       ORDER BY a.created_at DESC
       LIMIT 1`,
    );
    if (latestConcordium.rows[0]) {
      mandateId = latestConcordium.rows[0].id;
    } else {
      const latestAny = await pool.query<{ id: string }>(
        `SELECT id FROM earmark_paypal.mandates ORDER BY created_at DESC LIMIT 1`,
      );
      mandateId = latestAny.rows[0]?.id ?? null;
    }

    if (!mandateId) {
      return Response.json(
        { error: "NO_ACTIVE_MANDATE" },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }

    const updated = await pool.query<{
      consumed_minor: string;
      cap_minor: string;
    }>(
      `UPDATE earmark_paypal.mandates
       SET cap_minor = cap_minor + $1::bigint
       WHERE id = $2
       RETURNING consumed_minor::text, cap_minor::text`,
      [rawAdd, mandateId],
    );

    const row = updated.rows[0];
    if (!row) {
      return Response.json(
        { error: "MANDATE_UPDATE_FAILED" },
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
  } catch {
    return Response.json(
      { error: "BALANCE_UPDATE_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    await pool?.end().catch(() => {});
  }
}
