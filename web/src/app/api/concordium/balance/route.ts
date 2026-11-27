import pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import {
  getConcordiumAccountBalanceMicroCcd,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
} from "../../../../lib/concordium";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

    return Response.json(
      {
        ok: true,
        concordiumAgentId,
        agentAddress,
        agentBalanceMicroCcd,
        userAddress: rawUserAddress,
        userBalanceMicroCcd,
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
