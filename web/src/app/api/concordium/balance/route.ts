import { randomUUID } from "node:crypto";
import pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import {
  getConcordiumAccountBalanceMicroCcd,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
  transferFromAgentAccountMicroCcd,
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
            status: string;
            consumed_minor: string;
            cap_minor: string;
          }>(
            `SELECT status, consumed_minor::text, cap_minor::text
             FROM earmark_paypal.mandates
             WHERE agent_id = $1
             ORDER BY created_at DESC
             LIMIT 1`,
            [agentAddress],
          )
        : await pool.query<{
            status: string;
            consumed_minor: string;
            cap_minor: string;
          }>(
            `SELECT m.status, m.consumed_minor::text, m.cap_minor::text
             FROM earmark_paypal.attempts a
             JOIN earmark_paypal.mandates m ON m.id = a.mandate_id
             WHERE a.concordium_tx_hash IS NOT NULL
             ORDER BY a.created_at DESC
             LIMIT 1`,
          );
      if (res.rows[0]) {
        if (res.rows[0].status === "CLOSED") {
          consumedMinor = "0";
          capMinor = "0";
        } else {
          consumedMinor = res.rows[0].consumed_minor;
          capMinor = res.rows[0].cap_minor;
        }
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
    let body: {
      action?: unknown;
      amountMicroCcd?: unknown;
      addMicroCcd?: unknown;
      walletAddress?: unknown;
      txHash?: unknown;
    };
    try {
      body = (await request.json()) as {
        action?: unknown;
        amountMicroCcd?: unknown;
        addMicroCcd?: unknown;
        walletAddress?: unknown;
        txHash?: unknown;
      };
    } catch {
      return Response.json(
        { error: "INVALID_JSON" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const action =
      body.action === undefined || body.action === "fund"
        ? "fund"
        : body.action === "defund"
          ? "defund"
          : null;
    if (!action) {
      return Response.json(
        { error: "INVALID_ACTION" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const rawAmount =
      typeof body.amountMicroCcd === "string"
        ? body.amountMicroCcd.trim()
        : action === "fund" && typeof body.addMicroCcd === "string"
          ? body.addMicroCcd.trim()
          : "";
    if (!/^\d+$/.test(rawAmount) || BigInt(rawAmount) <= 0n) {
      return Response.json(
        { error: "INVALID_AMOUNT_MICRO_CCD" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const amountMicroCcd = BigInt(rawAmount);
    const walletAddress =
      typeof body.walletAddress === "string" && body.walletAddress.trim()
        ? body.walletAddress.trim()
        : undefined;
    if (walletAddress && !CONCORDIUM_ADDRESS_REGEX.test(walletAddress)) {
      return Response.json(
        { error: "INVALID_CONCORDIUM_ADDRESS" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    let txHash =
      typeof body.txHash === "string" && body.txHash.trim().length > 0
        ? body.txHash.trim().slice(0, 128)
        : undefined;

    const { agentAddress, concordiumAgentId } = getPublicConcordiumAgentInfo();
    const policyAgentId = agentAddress || "concordium-agent";

    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    const latest = agentAddress
      ? await pool.query<{
          id: string;
          owner_id: string;
          status: string;
          consumed_minor: string;
          cap_minor: string;
        }>(
          `SELECT id, owner_id, status, consumed_minor::text, cap_minor::text
           FROM earmark_paypal.mandates
           WHERE agent_id = $1
           ORDER BY created_at DESC
           LIMIT 1`,
          [agentAddress],
        )
      : await pool.query<{
          id: string;
          owner_id: string;
          status: string;
          consumed_minor: string;
          cap_minor: string;
        }>(
          `SELECT m.id, m.owner_id, m.status, m.consumed_minor::text, m.cap_minor::text
           FROM earmark_paypal.attempts a
           JOIN earmark_paypal.mandates m ON m.id = a.mandate_id
           WHERE a.concordium_tx_hash IS NOT NULL
           ORDER BY a.created_at DESC
           LIMIT 1`,
        );

    const existing = latest.rows[0];
    const currentAvailable = existing
      ? existing.status === "CLOSED"
        ? 0n
        : BigInt(
            computeAvailableAllowance(
              existing.cap_minor,
              existing.consumed_minor,
            ),
          )
      : DEFAULT_CAP_MINOR;

    if (action === "defund") {
      if (amountMicroCcd > currentAvailable) {
        return Response.json(
          { error: "Defund amount exceeds available Earmark Balance." },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
      if (walletAddress && agentAddress && walletAddress !== agentAddress) {
        txHash = await transferFromAgentAccountMicroCcd(
          walletAddress,
          amountMicroCcd,
        );
      }
      const newCapMinor = currentAvailable - amountMicroCcd;
      if (newCapMinor === 0n) {
        await pool.query(
          `UPDATE earmark_paypal.mandates
           SET status = 'CLOSED'
           WHERE agent_id = $1 AND status = 'ACTIVE'`,
          [policyAgentId],
        );
        await pool.query(
          `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail)
           VALUES ($1, NULL, 'EARMARK_DEFUNDED', $2)`,
          [
            existing?.id ?? null,
            JSON.stringify({
              amountMinor: amountMicroCcd.toString(),
              capMinor: "0",
              concordiumAgentId,
              ...(txHash ? { txHash } : {}),
              ...(walletAddress ? { walletAddress } : {}),
            }),
          ],
        );
        return Response.json(
          {
            ok: true,
            consumedMinor: "0",
            capMinor: "0",
            availableAllowanceMicroCcd: "0",
            ...(txHash ? { txHash } : {}),
          },
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      const now = Date.now();
      const newMandateId = randomUUID();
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
          newMandateId,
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

      await pool.query(
        `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail)
         VALUES ($1, NULL, 'EARMARK_DEFUNDED', $2)`,
        [
          newMandateId,
          JSON.stringify({
            amountMinor: amountMicroCcd.toString(),
            capMinor: row.cap_minor,
            concordiumAgentId,
            ...(txHash ? { txHash } : {}),
            ...(walletAddress ? { walletAddress } : {}),
          }),
        ],
      );

      const availableAllowanceMicroCcd = computeAvailableAllowance(
        row.cap_minor,
        row.consumed_minor,
      );
      return Response.json(
        {
          ok: true,
          consumedMinor: row.consumed_minor,
          capMinor: row.cap_minor,
          availableAllowanceMicroCcd,
          ...(txHash ? { txHash } : {}),
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    const newCapMinor = currentAvailable + amountMicroCcd;
    if (newCapMinor > MAX_CAP_MINOR) {
      return Response.json(
        { error: "ALLOWANCE_CAP_EXCEEDED" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    // earmark_paypal.mandates has an immutability trigger (protect_mandate) that
    // forbids modifying cap_minor on existing rows, so funding appends a new ACTIVE
    // mandate carrying forward currentAvailable + amountMicroCcd.
    const now = Date.now();
    const newMandateId = randomUUID();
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
        newMandateId,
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

    await pool.query(
      `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail)
       VALUES ($1, NULL, 'EARMARK_FUNDED', $2)`,
      [
        newMandateId,
        JSON.stringify({
          amountMinor: amountMicroCcd.toString(),
          capMinor: row.cap_minor,
          concordiumAgentId,
          ...(txHash ? { txHash } : {}),
          ...(walletAddress ? { walletAddress } : {}),
        }),
      ],
    );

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
