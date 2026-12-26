import { randomUUID } from "node:crypto";
import pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import { z } from "zod";
import {
  ensureOwnerAddressColumns,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
} from "../../../../lib/concordium";
import { isJudgeSandbox } from "../../../../lib/concordium-session";
import { POLICY_VERSION } from "../../../../lib/concordium-settle-engine";
import {
  resolveOperatorOwnerAddress,
  resolveOperatorSessionClaims,
} from "../../../../lib/payment-adapters/approvals";
import { validateBareConcordiumAddress } from "../../../../lib/payment-adapters/direct-transfer-concordium";
import { validateEvmRecipientAddress } from "../../../../lib/payment-adapters/evm-erc20-base-sepolia";
import { resolveMandateCurrency } from "../../../../lib/payment-adapters/executor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CAP_MINOR = 999_999_999_999_999_999n;
const TOOL_MERCHANT_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

const positiveMinorSchema = z
  .string()
  .trim()
  .regex(/^[1-9][0-9]{0,17}$/, "Must be a positive integer minor-unit string")
  .refine(
    (value) => {
      const n = BigInt(value);
      return n > 0n && n <= MAX_CAP_MINOR;
    },
    { message: "Amount must be greater than 0 and less than 1e18" },
  );

const createMandateSchema = z.strictObject({
  currency: z.enum(["CCD", "USDC"]),
  capMinor: positiveMinorSchema,
  perTransactionMinor: positiveMinorSchema,
  ttlDays: z.number().int().min(1).max(365).optional(),
  approvedMerchants: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
});

let multiCurrencySchemaReady: Promise<void> | null = null;

function ensureMultiCurrencyMandatesSchema(pool: pg.Pool): Promise<void> {
  if (!multiCurrencySchemaReady) {
    multiCurrencySchemaReady = (async () => {
      await ensureOwnerAddressColumns(pool);
      await pool.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'mandates_currency_check'
              AND conrelid = 'earmark_paypal.mandates'::regclass
          ) THEN
            ALTER TABLE earmark_paypal.mandates DROP CONSTRAINT mandates_currency_check;
          END IF;
          ALTER TABLE earmark_paypal.mandates
            ADD CONSTRAINT mandates_currency_check
            CHECK (currency IN ('USD','EUR','GBP','CAD','AUD','JPY','CCD','USDC'));
        EXCEPTION WHEN duplicate_object THEN
          NULL;
        END $$;
      `);
    })().catch((err) => {
      multiCurrencySchemaReady = null;
      throw err;
    });
  }
  return multiCurrencySchemaReady;
}

function safeErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const line = error.message.split("\n")[0]?.trim() || "";
  if (!line || /postgres(ql)?:\/\//i.test(line)) return fallback;
  return line.slice(0, 140);
}

function computeAvailableMinor(
  capMinor: string,
  consumedMinor: string,
  reservedMinor: string,
): string {
  const diff =
    BigInt(capMinor) - BigInt(consumedMinor) - BigInt(reservedMinor);
  return (diff > 0n ? diff : 0n).toString();
}

function validateAndNormalizeMerchants(
  currency: "CCD" | "USDC",
  merchants: readonly string[],
): { ok: true; normalized: string[] } | { ok: false; error: string; detail: string } {
  const deduped = new Set<string>();
  for (const raw of merchants) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (currency === "USDC") {
      const check = validateEvmRecipientAddress(trimmed);
      if (!check.valid || !check.normalized) {
        return {
          ok: false,
          error: "INVALID_APPROVED_MERCHANT",
          detail: `Invalid USDC recipient '${trimmed}': ${check.reason ?? "must be a bare 0x EVM address"}`,
        };
      }
      deduped.add(check.normalized);
    } else {
      const ccdCheck = validateBareConcordiumAddress(trimmed);
      if (ccdCheck.valid && ccdCheck.normalized) {
        deduped.add(ccdCheck.normalized);
      } else if (TOOL_MERCHANT_ID_REGEX.test(trimmed)) {
        deduped.add(trimmed);
      } else {
        return {
          ok: false,
          error: "INVALID_APPROVED_MERCHANT",
          detail: `Invalid CCD merchant '${trimmed}': must be a bare 50-char Base58 Concordium address or approved tool merchant ID.`,
        };
      }
    }
  }
  return { ok: true, normalized: Array.from(deduped) };
}

export async function GET(request: Request) {
  const ownerAddress = await resolveOperatorOwnerAddress(request);
  if (!ownerAddress) {
    return Response.json(
      { error: "UNAUTHORIZED", policyVersion: POLICY_VERSION },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let pool: pg.Pool | undefined;
  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureOwnerAddressColumns(pool);

    const res = await pool.query<{
      id: string;
      currency: string;
      cap_minor: string;
      consumed_minor: string;
      reserved_minor: string;
      per_transaction_minor: string;
      expires_at: Date;
      created_at: Date;
      approved_merchants: string[];
    }>(
      `SELECT m.id::text,
              m.currency,
              m.cap_minor::text,
              m.consumed_minor::text,
              m.reserved_minor::text,
              m.per_transaction_minor::text,
              m.expires_at,
              m.created_at,
              COALESCE(
                ARRAY(
                  SELECT am.merchant_id
                  FROM earmark_paypal.approved_merchants am
                  WHERE am.mandate_id = m.id
                  ORDER BY am.merchant_id
                ),
                ARRAY[]::text[]
              ) AS approved_merchants
       FROM earmark_paypal.mandates m
       WHERE m.owner_address = $1 AND m.status = 'ACTIVE'
       ORDER BY m.created_at DESC`,
      [ownerAddress],
    );

    const mandates = res.rows.map((row) => ({
      id: row.id,
      currency: resolveMandateCurrency(row.currency, ownerAddress),
      capMinor: row.cap_minor,
      consumedMinor: row.consumed_minor,
      availableMinor: computeAvailableMinor(
        row.cap_minor,
        row.consumed_minor,
        row.reserved_minor,
      ),
      perTransactionMinor: row.per_transaction_minor,
      expiresAt: row.expires_at.toISOString(),
      approvedMerchants: row.approved_merchants,
      createdAt: row.created_at.toISOString(),
    }));

    return Response.json(
      {
        ok: true,
        policyVersion: POLICY_VERSION,
        ownerAddress,
        count: mandates.length,
        mandates,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      {
        error: safeErrorMessage(error, "MANDATES_LIST_FAILED"),
        policyVersion: POLICY_VERSION,
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    await pool?.end().catch(() => {});
  }
}

export async function POST(request: Request) {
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
        error: "MCP_TOKEN_CANNOT_MUTATE_MANDATE",
        detail:
          "Scoped mcp-agent tokens cannot create or rotate mandates. Sign in as a human operator.",
        policyVersion: POLICY_VERSION,
      },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const ownerAddress = session.ownerAddress;

  if (
    isJudgeSandbox(ownerAddress) &&
    process.env.ALLOW_JUDGE_MANDATE_ROTATION !== "true"
  ) {
    return Response.json(
      {
        error: "JUDGE_SANDBOX_READ_ONLY",
        detail:
          "Creating or rotating mandates is disabled in read-only Judge Sandbox mode.",
        policyVersion: POLICY_VERSION,
      },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json(
      { error: "INVALID_JSON", policyVersion: POLICY_VERSION },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const parsed = createMandateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      {
        error: "INVALID_MANDATE_INPUT",
        details: parsed.error.issues.map((issue) => issue.message),
        policyVersion: POLICY_VERSION,
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { currency, capMinor, perTransactionMinor } = parsed.data;
  if (BigInt(perTransactionMinor) > BigInt(capMinor)) {
    return Response.json(
      {
        error: "PER_TRANSACTION_EXCEEDS_CAP",
        detail: "perTransactionMinor cannot exceed capMinor.",
        policyVersion: POLICY_VERSION,
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  let validatedMerchants: string[] | undefined;
  if (parsed.data.approvedMerchants !== undefined) {
    const merchantCheck = validateAndNormalizeMerchants(
      currency,
      parsed.data.approvedMerchants,
    );
    if (!merchantCheck.ok) {
      return Response.json(
        {
          error: merchantCheck.error,
          detail: merchantCheck.detail,
          policyVersion: POLICY_VERSION,
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    validatedMerchants = merchantCheck.normalized;
  }

  const ttlDays = parsed.data.ttlDays ?? 30;
  const nowMs = Date.now();
  const createdAtIso = new Date(nowMs).toISOString();
  const expiresAtIso = new Date(
    nowMs + ttlDays * 24 * 60 * 60 * 1000,
  ).toISOString();

  const { agentAddress, concordiumAgentId } = getPublicConcordiumAgentInfo();
  const fallbackAgentId = agentAddress || "concordium-agent";

  let pool: pg.Pool | undefined;
  let client: pg.PoolClient | undefined;
  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureMultiCurrencyMandatesSchema(pool);

    client = await pool.connect();
    await client.query("BEGIN");

    // Lock ONLY existing ACTIVE mandates for this owner matching the requested currency.
    // CCD rotation revokes legacy 'USD' and 'CCD' mandates without touching 'USDC'.
    // USDC rotation revokes ONLY 'USDC' mandates without touching 'CCD'/'USD'.
    const matchCurrencies = currency === "CCD" ? ["CCD", "USD"] : ["USDC"];
    const activeRes = await client.query<{
      id: string;
      owner_id: string;
      agent_id: string;
      cap_minor: string;
    }>(
      `SELECT id::text, owner_id, agent_id, cap_minor::text
       FROM earmark_paypal.mandates
       WHERE owner_address = $1
         AND status = 'ACTIVE'
         AND UPPER(currency) = ANY($2::text[])
       ORDER BY created_at DESC
       FOR UPDATE`,
      [ownerAddress, matchCurrencies],
    );

    const previous = activeRes.rows[0] ?? null;

    if (activeRes.rows.length > 0) {
      await client.query(
        `UPDATE earmark_paypal.mandates
         SET status = 'REVOKED'
         WHERE owner_address = $1
           AND status = 'ACTIVE'
           AND UPPER(currency) = ANY($2::text[])`,
        [ownerAddress, matchCurrencies],
      );
    }

    const newMandateId = randomUUID();
    const ownerId = previous?.owner_id ?? ownerAddress;
    const agentId = previous?.agent_id ?? fallbackAgentId;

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
        ownerAddress,
      ],
    );

    let finalMerchants: string[] = [];
    if (validatedMerchants !== undefined) {
      for (const merchantId of validatedMerchants) {
        await client.query(
          `INSERT INTO earmark_paypal.approved_merchants (mandate_id, merchant_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [newMandateId, merchantId],
        );
      }
      finalMerchants = validatedMerchants;
    } else if (previous) {
      await client.query(
        `INSERT INTO earmark_paypal.approved_merchants (mandate_id, merchant_id)
         SELECT $1, merchant_id
         FROM earmark_paypal.approved_merchants
         WHERE mandate_id = $2
         ON CONFLICT DO NOTHING`,
        [newMandateId, previous.id],
      );
    }

    if (currency === "CCD") {
      const defaultMerchant = process.env.CONCORDIUM_MERCHANT_ADDRESS?.trim();
      if (defaultMerchant && CONCORDIUM_ADDRESS_REGEX.test(defaultMerchant)) {
        await client.query(
          `INSERT INTO earmark_paypal.approved_merchants (mandate_id, merchant_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [newMandateId, defaultMerchant],
        );
      }
    }

    const merchantsRes = await client.query<{ merchant_id: string }>(
      `SELECT merchant_id
       FROM earmark_paypal.approved_merchants
       WHERE mandate_id = $1
       ORDER BY merchant_id`,
      [newMandateId],
    );
    finalMerchants = merchantsRes.rows.map((r) => r.merchant_id);

    const auditAction = previous ? "MANDATE_ROTATED" : "MANDATE_CREATED";
    await client.query(
      `INSERT INTO earmark_paypal.audit (mandate_id, attempt_id, action, detail, owner_address)
       VALUES ($1, NULL, $2, $3, $4)`,
      [
        newMandateId,
        auditAction,
        JSON.stringify({
          policyVersion: POLICY_VERSION,
          currency,
          previousMandateId: previous?.id ?? null,
          newMandateId,
          previousCapMinor: previous?.cap_minor ?? null,
          capMinor,
          perTransactionMinor,
          ttlDays,
          expiresAt: expiresAtIso,
          approvedMerchantsCount: finalMerchants.length,
          ownerAddress,
          concordiumAgentId,
        }),
        ownerAddress,
      ],
    );

    await client.query("COMMIT");

    return Response.json(
      {
        ok: true,
        policyVersion: POLICY_VERSION,
        action: auditAction,
        previousMandateId: previous?.id ?? null,
        mandate: {
          id: newMandateId,
          currency,
          capMinor,
          consumedMinor: "0",
          availableMinor: capMinor,
          perTransactionMinor,
          expiresAt: expiresAtIso,
          approvedMerchants: finalMerchants,
          createdAt: createdAtIso,
        },
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (client) {
      await client.query("ROLLBACK").catch(() => {});
    }
    return Response.json(
      {
        error: safeErrorMessage(error, "MANDATE_CREATE_FAILED"),
        policyVersion: POLICY_VERSION,
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    client?.release();
    await pool?.end().catch(() => {});
  }
}
