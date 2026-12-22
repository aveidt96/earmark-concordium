import { randomUUID } from "node:crypto";
import pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import {
  ensureOwnerAddressColumns,
  getConcordiumAccountBalanceMicroCcd,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
  getPublicConcordiumSponsorAddress,
  isSponsorLowGas,
  transferFromAgentAccountMicroCcd,
  verifyFinalizedCcdTransfer,
} from "../../../../lib/concordium";
import {
  getAuthenticatedOwnerAddress,
  isEvmAddress,
  isJudgeSandbox,
} from "../../../../lib/concordium-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

async function seedApprovedMerchant(
  pool: pg.Pool,
  mandateId: string,
): Promise<void> {
  const merchantAddress = process.env.CONCORDIUM_MERCHANT_ADDRESS?.trim();
  if (merchantAddress && CONCORDIUM_ADDRESS_REGEX.test(merchantAddress)) {
    await pool.query(
      `INSERT INTO earmark_paypal.approved_merchants (mandate_id, merchant_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [mandateId, merchantAddress],
    );
  }
}

export async function GET() {
  let pool: pg.Pool | undefined;
  try {
    const ownerAddress = await getAuthenticatedOwnerAddress();
    const judgeSandbox = isJudgeSandbox(ownerAddress);
    const isEvmOwner = isEvmAddress(ownerAddress);
    const isConcordiumOwner = Boolean(
      ownerAddress && CONCORDIUM_ADDRESS_REGEX.test(ownerAddress),
    );
    const walletType: "evm" | "concordium" | "judge" | null = judgeSandbox
      ? "judge"
      : isEvmOwner
        ? "evm"
        : isConcordiumOwner
          ? "concordium"
          : null;
    const { concordiumAgentId, agentAddress } = getPublicConcordiumAgentInfo();
    const sponsorAddress = getPublicConcordiumSponsorAddress();

    let agentBalanceMicroCcd: string | null = null;
    let userBalanceMicroCcd: string | null = null;
    let sponsorBalanceMicroCcd = "0";
    let sponsorLowGas = false;

    const [agentResult, userResult, sponsorResult] = await Promise.allSettled([
      agentAddress && CONCORDIUM_ADDRESS_REGEX.test(agentAddress)
        ? getConcordiumAccountBalanceMicroCcd(agentAddress)
        : Promise.resolve(null),
      ownerAddress && isConcordiumOwner
        ? getConcordiumAccountBalanceMicroCcd(ownerAddress)
        : Promise.resolve(null),
      sponsorAddress && CONCORDIUM_ADDRESS_REGEX.test(sponsorAddress)
        ? getConcordiumAccountBalanceMicroCcd(sponsorAddress)
        : Promise.resolve(null),
    ]);

    if (agentResult.status === "fulfilled") {
      agentBalanceMicroCcd = agentResult.value;
    }
    if (userResult.status === "fulfilled") {
      userBalanceMicroCcd = userResult.value;
    }
    if (sponsorResult.status === "fulfilled" && sponsorResult.value !== null) {
      sponsorBalanceMicroCcd = sponsorResult.value;
      sponsorLowGas = isSponsorLowGas(sponsorBalanceMicroCcd);
    }

    let mandateId: string | null = null;
    let consumedMinor = "0";
    let capMinor = "0";
    let perTransactionMinor: string | null = null;
    let expiresAt: string | null = null;

    if (ownerAddress) {
      try {
        pool = new pg.Pool({ connectionString: getDatabaseUrl() });
        await ensureOwnerAddressColumns(pool);
        const res = await pool.query<{
          id: string;
          status: string;
          consumed_minor: string;
          cap_minor: string;
          per_transaction_minor: string;
          expires_at: Date;
        }>(
          `SELECT id::text, status, consumed_minor::text, cap_minor::text,
                  per_transaction_minor::text, expires_at
           FROM earmark_paypal.mandates
           WHERE owner_address = $1
           ORDER BY created_at DESC
           LIMIT 1`,
          [ownerAddress],
        );
        const row = res.rows[0];
        if (row && row.status === "ACTIVE") {
          mandateId = row.id;
          consumedMinor = row.consumed_minor;
          capMinor = row.cap_minor;
          perTransactionMinor = row.per_transaction_minor;
          expiresAt = row.expires_at.toISOString();
        }
      } catch {
        // Default new or unreachable wallet to 0.0000 CCD.
      }
    }

    const availableAllowanceMicroCcd = computeAvailableAllowance(
      capMinor,
      consumedMinor,
    );

    return Response.json(
      {
        ok: true,
        authenticated: Boolean(ownerAddress),
        isJudgeSandbox: judgeSandbox,
        walletType,
        ownerAddress,
        concordiumAgentId,
        agentAddress,
        agentBalanceMicroCcd,
        sponsorAddress,
        sponsorBalanceMicroCcd,
        sponsorLowGas,
        userAddress: ownerAddress,
        userBalanceMicroCcd,
        availableAllowanceMicroCcd,
        mandate: {
          ...(mandateId ? { id: mandateId } : {}),
          consumedMinor,
          capMinor,
          ...(perTransactionMinor ? { perTransactionMinor } : {}),
          ...(expiresAt ? { expiresAt } : {}),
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
    const ownerAddress = await getAuthenticatedOwnerAddress();
    if (!ownerAddress) {
      return Response.json(
        { error: "UNAUTHORIZED" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (isJudgeSandbox(ownerAddress)) {
      return Response.json(
        { error: "Fund and Defund are disabled in Judge Sandbox mode." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (!CONCORDIUM_ADDRESS_REGEX.test(ownerAddress)) {
      return Response.json(
        { error: "CONCORDIUM_WALLET_REQUIRED" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    let body: {
      action?: unknown;
      amountMicroCcd?: unknown;
      addMicroCcd?: unknown;
      txHash?: unknown;
    };
    try {
      body = (await request.json()) as {
        action?: unknown;
        amountMicroCcd?: unknown;
        addMicroCcd?: unknown;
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
    let txHash =
      typeof body.txHash === "string" && body.txHash.trim().length > 0
        ? body.txHash.trim().slice(0, 128)
        : undefined;

    const { agentAddress, concordiumAgentId } = getPublicConcordiumAgentInfo();
    const policyAgentId = agentAddress || "concordium-agent";

    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureOwnerAddressColumns(pool);

    const latest = await pool.query<{
      id: string;
      status: string;
      consumed_minor: string;
      cap_minor: string;
    }>(
      `SELECT id, status, consumed_minor::text, cap_minor::text
       FROM earmark_paypal.mandates
       WHERE owner_address = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [ownerAddress],
    );

    const existing = latest.rows[0];
    const currentAvailable =
      existing && existing.status !== "CLOSED"
        ? BigInt(
            computeAvailableAllowance(
              existing.cap_minor,
              existing.consumed_minor,
            ),
          )
        : 0n;

    if (action === "defund") {
      if (amountMicroCcd > currentAvailable) {
        return Response.json(
          { error: "Defund amount exceeds available Earmark Balance." },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
      if (agentAddress && ownerAddress !== agentAddress) {
        txHash = await transferFromAgentAccountMicroCcd(
          ownerAddress,
          amountMicroCcd,
        );
      }
      const newCapMinor = currentAvailable - amountMicroCcd;

      await pool.query(
        `UPDATE earmark_paypal.mandates
         SET status = 'CLOSED'
         WHERE owner_address = $1 AND status = 'ACTIVE'`,
        [ownerAddress],
      );

      if (newCapMinor === 0n) {
        await pool.query(
          `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail, owner_address)
           VALUES ($1, NULL, 'EARMARK_DEFUNDED', $2, $3)`,
          [
            existing?.id ?? null,
            JSON.stringify({
              amountMinor: amountMicroCcd.toString(),
              capMinor: "0",
              concordiumAgentId,
              walletAddress: ownerAddress,
              ...(txHash ? { txHash } : {}),
            }),
            ownerAddress,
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
      const inserted = await pool.query<{
        consumed_minor: string;
        cap_minor: string;
      }>(
        `INSERT INTO earmark_paypal.mandates
           (id, owner_id, agent_id, currency, cap_minor, per_transaction_minor, reserved_minor, consumed_minor, status, expires_at, created_at, owner_address)
         VALUES ($1, $2, $3, 'USD', $4, $5, 0, 0, 'ACTIVE', $6, $7, $8)
         RETURNING consumed_minor::text, cap_minor::text`,
        [
          newMandateId,
          ownerAddress,
          policyAgentId,
          newCapMinor.toString(),
          newCapMinor.toString(),
          new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
          new Date(now).toISOString(),
          ownerAddress,
        ],
      );

      const row = inserted.rows[0];
      if (!row) {
        return Response.json(
          { error: "MANDATE_INSERT_FAILED" },
          { status: 500, headers: { "Cache-Control": "no-store" } },
        );
      }
      await seedApprovedMerchant(pool, newMandateId);

      await pool.query(
        `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail, owner_address)
         VALUES ($1, NULL, 'EARMARK_DEFUNDED', $2, $3)`,
        [
          newMandateId,
          JSON.stringify({
            amountMinor: amountMicroCcd.toString(),
            capMinor: row.cap_minor,
            concordiumAgentId,
            walletAddress: ownerAddress,
            ...(txHash ? { txHash } : {}),
          }),
          ownerAddress,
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

    // action === "fund": verify finalized on-chain transfer from authenticated owner_address to agentAddress.
    if (agentAddress && ownerAddress !== agentAddress) {
      if (!txHash) {
        return Response.json(
          { error: "MISSING_TX_HASH" },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
      const replay = await pool.query<{ id: string }>(
        `SELECT id::text FROM earmark_paypal.audit
         WHERE action = 'EARMARK_FUNDED' AND detail LIKE $1
         LIMIT 1`,
        [`%"txHash":"${txHash}"%`],
      );
      if (replay.rows[0]) {
        return Response.json(
          { error: "TX_ALREADY_CREDITED" },
          { status: 409, headers: { "Cache-Control": "no-store" } },
        );
      }
      const verified = await verifyFinalizedCcdTransfer({
        txHash,
        expectedSender: ownerAddress,
        expectedRecipient: agentAddress,
        expectedMicroCcd: amountMicroCcd,
      });
      if (!verified.ok) {
        return Response.json(
          { error: verified.error },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
    }

    const newCapMinor = currentAvailable + amountMicroCcd;
    if (newCapMinor > MAX_CAP_MINOR) {
      return Response.json(
        { error: "ALLOWANCE_CAP_EXCEEDED" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    // Close prior active mandates for this owner_address before appending the new ACTIVE epoch.
    await pool.query(
      `UPDATE earmark_paypal.mandates
       SET status = 'CLOSED'
       WHERE owner_address = $1 AND status = 'ACTIVE'`,
      [ownerAddress],
    );

    const now = Date.now();
    const newMandateId = randomUUID();
    const inserted = await pool.query<{
      consumed_minor: string;
      cap_minor: string;
    }>(
      `INSERT INTO earmark_paypal.mandates
         (id, owner_id, agent_id, currency, cap_minor, per_transaction_minor, reserved_minor, consumed_minor, status, expires_at, created_at, owner_address)
       VALUES ($1, $2, $3, 'USD', $4, $5, 0, 0, 'ACTIVE', $6, $7, $8)
       RETURNING consumed_minor::text, cap_minor::text`,
      [
        newMandateId,
        ownerAddress,
        policyAgentId,
        newCapMinor.toString(),
        newCapMinor.toString(),
        new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
        new Date(now).toISOString(),
        ownerAddress,
      ],
    );

    const row = inserted.rows[0];
    if (!row) {
      return Response.json(
        { error: "MANDATE_INSERT_FAILED" },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      );
    }
    await seedApprovedMerchant(pool, newMandateId);

    await pool.query(
      `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail, owner_address)
       VALUES ($1, NULL, 'EARMARK_FUNDED', $2, $3)`,
      [
        newMandateId,
        JSON.stringify({
          amountMinor: amountMicroCcd.toString(),
          capMinor: row.cap_minor,
          concordiumAgentId,
          walletAddress: ownerAddress,
          ...(txHash ? { txHash } : {}),
        }),
        ownerAddress,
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
