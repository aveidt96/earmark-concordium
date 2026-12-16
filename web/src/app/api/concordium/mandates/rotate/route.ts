import { randomUUID } from "node:crypto";
import pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import { z } from "zod";
import {
  ensureOwnerAddressColumns,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
} from "../../../../../lib/concordium";
import {
  getAuthenticatedOwnerAddress,
  isJudgeSandbox,
} from "../../../../../lib/concordium-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CAP_MINOR = 999_999_999_999_999_999n;
const DEFAULT_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;

const positiveMinorSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, "Must be an integer microCCD amount")
  .refine(
    (value) => {
      const n = BigInt(value);
      return n > 0n && n <= MAX_CAP_MINOR;
    },
    { message: "Amount must be greater than 0 and less than 1e18" },
  );

const rotateMandateSchema = z.strictObject({
  capMinor: positiveMinorSchema,
  perTransactionMinor: positiveMinorSchema.optional(),
  expiresAt: z.string().trim().min(1).max(64).optional(),
});

function safeErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const line = error.message.split("\n")[0]?.trim() || "";
  if (!line || /postgres(ql)?:\/\//i.test(line)) return fallback;
  return line.slice(0, 120);
}

export async function POST(request: Request) {
  let pool: pg.Pool | undefined;
  let client: pg.PoolClient | undefined;
  try {
    const ownerAddress = await getAuthenticatedOwnerAddress();
    if (!ownerAddress) {
      return Response.json(
        { error: "UNAUTHORIZED" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (
      isJudgeSandbox(ownerAddress) &&
      process.env.ALLOW_JUDGE_MANDATE_ROTATION !== "true"
    ) {
      return Response.json(
        {
          error:
            "Mandate rotation is disabled in read-only Judge Sandbox mode.",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return Response.json(
        { error: "INVALID_JSON" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const parsed = rotateMandateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return Response.json(
        {
          error: "INVALID_ROTATE_INPUT",
          details: parsed.error.issues.map((issue) => issue.message),
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const capMinor = parsed.data.capMinor;
    const perTransactionMinor = parsed.data.perTransactionMinor ?? capMinor;

    if (BigInt(perTransactionMinor) > BigInt(capMinor)) {
      return Response.json(
        { error: "PER_TRANSACTION_EXCEEDS_CAP" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const nowMs = Date.now();
    let expiresAtDate: Date;
    if (parsed.data.expiresAt) {
      const parsedDate = new Date(parsed.data.expiresAt);
      if (Number.isNaN(parsedDate.getTime()) || parsedDate.getTime() <= nowMs) {
        return Response.json(
          { error: "EXPIRES_AT_MUST_BE_FUTURE_ISO_TIMESTAMP" },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
      expiresAtDate = parsedDate;
    } else {
      expiresAtDate = new Date(nowMs + DEFAULT_EXPIRY_MS);
    }

    const { agentAddress, concordiumAgentId } = getPublicConcordiumAgentInfo();
    const fallbackAgentId = agentAddress || "concordium-agent";

    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureOwnerAddressColumns(pool);

    client = await pool.connect();
    await client.query("BEGIN");

    const activeRes = await client.query<{
      id: string;
      owner_id: string;
      agent_id: string;
      currency: string;
      cap_minor: string;
      per_transaction_minor: string;
      consumed_minor: string;
      reserved_minor: string;
      owner_address: string | null;
    }>(
      `SELECT id::text, owner_id, agent_id, currency,
              cap_minor::text, per_transaction_minor::text,
              consumed_minor::text, reserved_minor::text, owner_address
       FROM earmark_paypal.mandates
       WHERE owner_address = $1 AND status = 'ACTIVE'
       ORDER BY created_at DESC
       FOR UPDATE`,
      [ownerAddress],
    );

    const previous = activeRes.rows[0] ?? null;

    if (previous) {
      await client.query(
        `UPDATE earmark_paypal.mandates
         SET status = 'REVOKED'
         WHERE owner_address = $1 AND status = 'ACTIVE'`,
        [ownerAddress],
      );
    }

    const newMandateId = randomUUID();
    const ownerId = previous?.owner_id ?? ownerAddress;
    const agentId = previous?.agent_id ?? fallbackAgentId;
    const currency = previous?.currency ?? "USD";
    const resolvedOwnerAddress = previous?.owner_address ?? ownerAddress;
    const createdAtIso = new Date(nowMs).toISOString();
    const expiresAtIso = expiresAtDate.toISOString();

    await client.query(
      `INSERT INTO earmark_paypal.mandates
         (id, owner_id, agent_id, currency, cap_minor, per_transaction_minor,
          reserved_minor, consumed_minor, status, expires_at, created_at, owner_address)
       VALUES ($1, $2, $3, $4, $5, $6, 0, 0, 'ACTIVE', $7, $8, $9)`,
      [
        newMandateId,
        ownerId,
        agentId,
        currency,
        capMinor,
        perTransactionMinor,
        expiresAtIso,
        createdAtIso,
        resolvedOwnerAddress,
      ],
    );

    if (previous) {
      await client.query(
        `INSERT INTO earmark_paypal.approved_merchants (mandate_id, merchant_id)
         SELECT $1, merchant_id
         FROM earmark_paypal.approved_merchants
         WHERE mandate_id = $2
         ON CONFLICT DO NOTHING`,
        [newMandateId, previous.id],
      );
    }

    const merchantAddress = process.env.CONCORDIUM_MERCHANT_ADDRESS?.trim();
    if (merchantAddress && CONCORDIUM_ADDRESS_REGEX.test(merchantAddress)) {
      await client.query(
        `INSERT INTO earmark_paypal.approved_merchants (mandate_id, merchant_id)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [newMandateId, merchantAddress],
      );
    }

    await client.query(
      `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail, owner_address)
       VALUES ($1, NULL, 'MANDATE_ROTATED', $2, $3)`,
      [
        newMandateId,
        JSON.stringify({
          previousMandateId: previous?.id ?? null,
          newMandateId,
          previousCapMinor: previous?.cap_minor ?? null,
          capMinor,
          perTransactionMinor,
          expiresAt: expiresAtIso,
          ownerAddress: resolvedOwnerAddress,
          concordiumAgentId,
        }),
        resolvedOwnerAddress,
      ],
    );

    await client.query("COMMIT");

    return Response.json(
      {
        ok: true,
        previousMandateId: previous?.id ?? null,
        newMandateId,
        availableAllowanceMicroCcd: capMinor,
        mandate: {
          id: newMandateId,
          ownerId,
          ownerAddress: resolvedOwnerAddress,
          agentId,
          currency,
          capMinor,
          perTransactionMinor,
          consumedMinor: "0",
          reservedMinor: "0",
          status: "ACTIVE",
          expiresAt: expiresAtIso,
          createdAt: createdAtIso,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (client) {
      await client.query("ROLLBACK").catch(() => {});
    }
    return Response.json(
      { error: safeErrorMessage(error, "MANDATE_ROTATION_FAILED") },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    client?.release();
    await pool?.end().catch(() => {});
  }
}
