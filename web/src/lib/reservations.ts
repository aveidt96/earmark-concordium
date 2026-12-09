import "server-only";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { getDatabaseUrl } from "./concordium";

export type ReservationStatus =
  | "RESERVED"
  | "SETTLED"
  | "EXPIRED"
  | "RELEASED";

export interface ReservationRecord {
  reservationId: string;
  reservation_id: string;
  parentId: string;
  childAgentId: string;
  requestId: string;
  amountMinor: string;
  status: ReservationStatus;
  txHash: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReservationOpResult {
  status: number;
  body: Record<string, unknown>;
}

interface ReservationDbRow {
  reservation_id: string;
  parent_id: string;
  child_agent_id: string;
  request_id: string;
  amount_minor: string;
  status: ReservationStatus;
  tx_hash: string | null;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
  is_expired?: boolean;
}

let reservationSchemaReady: Promise<void> | null = null;

export function ensureReservationTables(pool: pg.Pool): Promise<void> {
  if (!reservationSchemaReady) {
    reservationSchemaReady = (async () => {
      await pool.query(`CREATE SCHEMA IF NOT EXISTS earmark_paypal`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS earmark_paypal.parent_mandates (
          parent_id TEXT PRIMARY KEY,
          parent_cap_minor BIGINT NOT NULL CHECK (parent_cap_minor >= 0),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS earmark_paypal.child_agent_caps (
          parent_id TEXT NOT NULL REFERENCES earmark_paypal.parent_mandates(parent_id) ON DELETE CASCADE,
          child_agent_id TEXT NOT NULL,
          individual_cap_minor BIGINT NOT NULL CHECK (individual_cap_minor >= 0),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (parent_id, child_agent_id)
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS earmark_paypal.reservations (
          reservation_id TEXT PRIMARY KEY,
          parent_id TEXT NOT NULL REFERENCES earmark_paypal.parent_mandates(parent_id) ON DELETE CASCADE,
          child_agent_id TEXT NOT NULL,
          request_id TEXT NOT NULL UNIQUE,
          amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
          status TEXT NOT NULL CHECK (status IN ('RESERVED', 'SETTLED', 'EXPIRED', 'RELEASED')),
          tx_hash TEXT,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          FOREIGN KEY (parent_id, child_agent_id)
            REFERENCES earmark_paypal.child_agent_caps(parent_id, child_agent_id)
            ON DELETE CASCADE
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS reservations_parent_status_expires_idx
          ON earmark_paypal.reservations (parent_id, status, expires_at)
      `);
    })().catch((err) => {
      reservationSchemaReady = null;
      throw err;
    });
  }
  return reservationSchemaReady;
}

export function parseMicroCcdAmount(
  minorInput: unknown,
  ccdInput: unknown,
  options: { allowZero?: boolean } = {},
): bigint | null {
  const allowZero = options.allowZero === true;

  if (minorInput !== undefined && minorInput !== null && minorInput !== "") {
    let parsed: bigint;
    if (typeof minorInput === "bigint") {
      parsed = minorInput;
    } else if (typeof minorInput === "number") {
      if (!Number.isFinite(minorInput) || !Number.isInteger(minorInput)) {
        return null;
      }
      parsed = BigInt(minorInput);
    } else if (typeof minorInput === "string") {
      const trimmed = minorInput.trim();
      if (!/^\d+$/.test(trimmed)) return null;
      parsed = BigInt(trimmed);
    } else {
      return null;
    }
    return allowZero ? (parsed >= 0n ? parsed : null) : parsed > 0n ? parsed : null;
  }

  if (ccdInput !== undefined && ccdInput !== null && ccdInput !== "") {
    const num =
      typeof ccdInput === "number"
        ? ccdInput
        : typeof ccdInput === "string"
          ? Number(ccdInput.trim())
          : Number.NaN;
    if (!Number.isFinite(num)) return null;
    const micro = BigInt(Math.round(num * 1_000_000));
    return allowZero ? (micro >= 0n ? micro : null) : micro > 0n ? micro : null;
  }

  return null;
}

function mapReservationRow(row: ReservationDbRow): ReservationRecord {
  return {
    reservationId: row.reservation_id,
    reservation_id: row.reservation_id,
    parentId: row.parent_id,
    childAgentId: row.child_agent_id,
    requestId: row.request_id,
    amountMinor: row.amount_minor,
    status: row.status,
    txHash: row.tx_hash,
    expiresAt: row.expires_at.toISOString(),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function clampNonNegative(value: bigint): string {
  return (value > 0n ? value : 0n).toString();
}

async function reconcileByRequestId(
  pool: pg.Pool,
  requestId: string,
): Promise<ReservationOpResult | null> {
  const existingRes = await pool.query<ReservationDbRow>(
    `SELECT reservation_id::text, parent_id, child_agent_id, request_id,
            amount_minor::text, status, tx_hash, expires_at, created_at, updated_at,
            (expires_at <= NOW()) AS is_expired
     FROM earmark_paypal.reservations
     WHERE request_id = $1
     LIMIT 1`,
    [requestId],
  );
  const existing = existingRes.rows[0];
  if (!existing) return null;

  if (existing.status === "RESERVED" && existing.is_expired) {
    const updatedRes = await pool.query<ReservationDbRow>(
      `UPDATE earmark_paypal.reservations
       SET status = 'EXPIRED', updated_at = NOW()
       WHERE reservation_id = $1 AND status = 'RESERVED'
       RETURNING reservation_id::text, parent_id, child_agent_id, request_id,
                 amount_minor::text, status, tx_hash, expires_at, created_at, updated_at`,
      [existing.reservation_id],
    );
    const expiredRow = updatedRes.rows[0] ?? {
      ...existing,
      status: "EXPIRED" as const,
    };
    return {
      status: 410,
      body: {
        ok: false,
        error: "RESERVATION_EXPIRED",
        errorCode: "RESERVATION_EXPIRED",
        reconciled: true,
        reservation: mapReservationRow(expiredRow),
      },
    };
  }

  if (existing.status === "RESERVED" || existing.status === "SETTLED") {
    return {
      status: 200,
      body: {
        ok: true,
        idempotentReplay: true,
        reconciled: true,
        reservation: mapReservationRow(existing),
      },
    };
  }

  if (existing.status === "EXPIRED") {
    return {
      status: 410,
      body: {
        ok: false,
        error: "RESERVATION_EXPIRED",
        errorCode: "RESERVATION_EXPIRED",
        reconciled: true,
        reservation: mapReservationRow(existing),
      },
    };
  }

  return {
    status: 409,
    body: {
      ok: false,
      error: "RESERVATION_RELEASED",
      errorCode: "RESERVATION_RELEASED",
      reconciled: true,
      reservation: mapReservationRow(existing),
    },
  };
}

export async function seedHierarchicalBudget(input: {
  parentId: string;
  parentCapMinor: bigint;
  children: Array<{ childAgentId: string; individualCapMinor: bigint }>;
  reset?: boolean | undefined;
}): Promise<ReservationOpResult> {
  let pool: pg.Pool | undefined;
  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureReservationTables(pool);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO earmark_paypal.parent_mandates (parent_id, parent_cap_minor, updated_at)
         VALUES ($1, $2::bigint, NOW())
         ON CONFLICT (parent_id)
         DO UPDATE SET parent_cap_minor = EXCLUDED.parent_cap_minor, updated_at = NOW()`,
        [input.parentId, input.parentCapMinor.toString()],
      );

      if (input.reset) {
        await client.query(
          `DELETE FROM earmark_paypal.reservations WHERE parent_id = $1`,
          [input.parentId],
        );
      }

      for (const child of input.children) {
        await client.query(
          `INSERT INTO earmark_paypal.child_agent_caps
             (parent_id, child_agent_id, individual_cap_minor, updated_at)
           VALUES ($1, $2, $3::bigint, NOW())
           ON CONFLICT (parent_id, child_agent_id)
           DO UPDATE SET individual_cap_minor = EXCLUDED.individual_cap_minor, updated_at = NOW()`,
          [input.parentId, child.childAgentId, child.individualCapMinor.toString()],
        );
      }

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    return {
      status: 200,
      body: {
        ok: true,
        parentId: input.parentId,
        parentCapMinor: input.parentCapMinor.toString(),
        reset: Boolean(input.reset),
        children: input.children.map((c) => ({
          childAgentId: c.childAgentId,
          individualCapMinor: c.individualCapMinor.toString(),
        })),
      },
    };
  } finally {
    await pool?.end().catch(() => {});
  }
}

export async function createHierarchicalReservation(input: {
  parentId: string;
  childAgentId: string;
  amountMinor: bigint;
  ttlSeconds?: number | undefined;
  requestId: string;
}): Promise<ReservationOpResult> {
  const ttlSeconds =
    typeof input.ttlSeconds === "number" &&
    Number.isFinite(input.ttlSeconds) &&
    input.ttlSeconds > 0
      ? Math.min(86_400, input.ttlSeconds)
      : 30;

  let pool: pg.Pool | undefined;
  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureReservationTables(pool);

    // Step A: Reconcile requestId first before locking or creating any hold.
    const reconciled = await reconcileByRequestId(pool, input.requestId);
    if (reconciled) {
      return reconciled;
    }

    // Step B: Transactional parent lock + TTL expiry sweep + cap enforcement.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const parentRes = await client.query<{
        parent_id: string;
        parent_cap_minor: string;
      }>(
        `SELECT parent_id, parent_cap_minor::text
         FROM earmark_paypal.parent_mandates
         WHERE parent_id = $1
         FOR UPDATE`,
        [input.parentId],
      );
      const parentRow = parentRes.rows[0];
      if (!parentRow) {
        await client.query("ROLLBACK");
        return {
          status: 404,
          body: {
            ok: false,
            error: "PARENT_MANDATE_NOT_FOUND",
            parentId: input.parentId,
          },
        };
      }

      const childRes = await client.query<{
        child_agent_id: string;
        individual_cap_minor: string;
      }>(
        `SELECT child_agent_id, individual_cap_minor::text
         FROM earmark_paypal.child_agent_caps
         WHERE parent_id = $1 AND child_agent_id = $2
         FOR UPDATE`,
        [input.parentId, input.childAgentId],
      );
      const childRow = childRes.rows[0];
      if (!childRow) {
        await client.query("ROLLBACK");
        return {
          status: 404,
          body: {
            ok: false,
            error: "CHILD_AGENT_NOT_FOUND",
            parentId: input.parentId,
            childAgentId: input.childAgentId,
          },
        };
      }

      const swept = await client.query<{ reservation_id: string }>(
        `UPDATE earmark_paypal.reservations
         SET status = 'EXPIRED', updated_at = NOW()
         WHERE parent_id = $1 AND status = 'RESERVED' AND expires_at <= NOW()
         RETURNING reservation_id`,
        [input.parentId],
      );
      const expiredReleasedCount = swept.rowCount ?? swept.rows.length;

      const usageRes = await client.query<{
        parent_used_minor: string;
        child_used_minor: string;
      }>(
        `SELECT
           COALESCE(SUM(amount_minor), 0)::text AS parent_used_minor,
           COALESCE(SUM(CASE WHEN child_agent_id = $2 THEN amount_minor ELSE 0 END), 0)::text AS child_used_minor
         FROM earmark_paypal.reservations
         WHERE parent_id = $1 AND status IN ('RESERVED', 'SETTLED')`,
        [input.parentId, input.childAgentId],
      );
      const parentCap = BigInt(parentRow.parent_cap_minor);
      const childCap = BigInt(childRow.individual_cap_minor);
      const parentUsed = BigInt(usageRes.rows[0]?.parent_used_minor ?? "0");
      const childUsed = BigInt(usageRes.rows[0]?.child_used_minor ?? "0");

      if (childUsed + input.amountMinor > childCap) {
        await client.query("COMMIT");
        return {
          status: 403,
          body: {
            ok: false,
            error: "CHILD_CAP_EXCEEDED",
            errorCode: "CHILD_CAP_EXCEEDED",
            parentId: input.parentId,
            childAgentId: input.childAgentId,
            requestedAmountMinor: input.amountMinor.toString(),
            parentCapMinor: parentCap.toString(),
            parentUsedMinor: parentUsed.toString(),
            parentRemainingMinor: clampNonNegative(parentCap - parentUsed),
            childCapMinor: childCap.toString(),
            childUsedMinor: childUsed.toString(),
            childRemainingMinor: clampNonNegative(childCap - childUsed),
            expiredReleasedCount,
          },
        };
      }

      if (parentUsed + input.amountMinor > parentCap) {
        await client.query("COMMIT");
        return {
          status: 403,
          body: {
            ok: false,
            error: "PARENT_CAP_EXCEEDED",
            errorCode: "PARENT_CAP_EXCEEDED",
            parentId: input.parentId,
            childAgentId: input.childAgentId,
            requestedAmountMinor: input.amountMinor.toString(),
            parentCapMinor: parentCap.toString(),
            parentUsedMinor: parentUsed.toString(),
            parentRemainingMinor: clampNonNegative(parentCap - parentUsed),
            childCapMinor: childCap.toString(),
            childUsedMinor: childUsed.toString(),
            childRemainingMinor: clampNonNegative(childCap - childUsed),
            expiredReleasedCount,
          },
        };
      }

      const reservationId = randomUUID();
      const insertedRes = await client.query<ReservationDbRow>(
        `INSERT INTO earmark_paypal.reservations
           (reservation_id, parent_id, child_agent_id, request_id, amount_minor, status, expires_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5::bigint, 'RESERVED', NOW() + make_interval(secs => $6::double precision), NOW(), NOW())
         RETURNING reservation_id::text, parent_id, child_agent_id, request_id,
                   amount_minor::text, status, tx_hash, expires_at, created_at, updated_at`,
        [
          reservationId,
          input.parentId,
          input.childAgentId,
          input.requestId,
          input.amountMinor.toString(),
          ttlSeconds,
        ],
      );
      await client.query("COMMIT");

      const created = insertedRes.rows[0]!;
      const nextParentUsed = parentUsed + input.amountMinor;
      const nextChildUsed = childUsed + input.amountMinor;

      return {
        status: 201,
        body: {
          ok: true,
          idempotentReplay: false,
          expiredReleasedCount,
          reservation: mapReservationRow(created),
          parentCapMinor: parentCap.toString(),
          parentUsedMinor: nextParentUsed.toString(),
          parentRemainingMinor: clampNonNegative(parentCap - nextParentUsed),
          childCapMinor: childCap.toString(),
          childUsedMinor: nextChildUsed.toString(),
          childRemainingMinor: clampNonNegative(childCap - nextChildUsed),
        },
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      const pgCode =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code)
          : "";
      if (pgCode === "23505") {
        const winner = await reconcileByRequestId(pool, input.requestId);
        if (winner) return winner;
      }
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await pool?.end().catch(() => {});
  }
}

async function transitionReservation(input: {
  target: "SETTLED" | "RELEASED";
  reservationId?: string | undefined;
  requestId?: string | undefined;
  txHash?: string | undefined;
}): Promise<ReservationOpResult> {
  const byId = input.reservationId?.trim();
  const byReq = input.requestId?.trim();
  if (!byId && !byReq) {
    return {
      status: 400,
      body: { ok: false, error: "RESERVATION_IDENTIFIER_REQUIRED" },
    };
  }

  let pool: pg.Pool | undefined;
  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureReservationTables(pool);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const lookupRes = await client.query<ReservationDbRow>(
        byId
          ? `SELECT reservation_id::text, parent_id, child_agent_id, request_id,
                    amount_minor::text, status, tx_hash, expires_at, created_at, updated_at,
                    (expires_at <= NOW()) AS is_expired
             FROM earmark_paypal.reservations
             WHERE reservation_id::text = $1
             FOR UPDATE`
          : `SELECT reservation_id::text, parent_id, child_agent_id, request_id,
                    amount_minor::text, status, tx_hash, expires_at, created_at, updated_at,
                    (expires_at <= NOW()) AS is_expired
             FROM earmark_paypal.reservations
             WHERE request_id = $1
             FOR UPDATE`,
        [byId ?? byReq],
      );
      const row = lookupRes.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return {
          status: 404,
          body: {
            ok: false,
            error: "RESERVATION_NOT_FOUND",
            errorCode: "RESERVATION_NOT_FOUND",
          },
        };
      }

      if (row.status === "RESERVED" && row.is_expired) {
        const expRes = await client.query<ReservationDbRow>(
          `UPDATE earmark_paypal.reservations
           SET status = 'EXPIRED', updated_at = NOW()
           WHERE reservation_id::text = $1
           RETURNING reservation_id::text, parent_id, child_agent_id, request_id,
                     amount_minor::text, status, tx_hash, expires_at, created_at, updated_at`,
          [row.reservation_id],
        );
        await client.query("COMMIT");
        return {
          status: 410,
          body: {
            ok: false,
            error: "RESERVATION_EXPIRED",
            errorCode: "RESERVATION_EXPIRED",
            reconciled: true,
            reservation: mapReservationRow(
              expRes.rows[0] ?? { ...row, status: "EXPIRED" },
            ),
          },
        };
      }

      if (row.status === "EXPIRED") {
        await client.query("ROLLBACK");
        return {
          status: 410,
          body: {
            ok: false,
            error: "RESERVATION_EXPIRED",
            errorCode: "RESERVATION_EXPIRED",
            reconciled: true,
            reservation: mapReservationRow(row),
          },
        };
      }

      if (row.status === input.target) {
        await client.query("ROLLBACK");
        return {
          status: 200,
          body: {
            ok: true,
            idempotentReplay: true,
            reconciled: true,
            reservation: mapReservationRow(row),
          },
        };
      }

      if (row.status !== "RESERVED") {
        await client.query("ROLLBACK");
        const errCode =
          row.status === "RELEASED"
            ? "RESERVATION_RELEASED"
            : "RESERVATION_ALREADY_SETTLED";
        return {
          status: 409,
          body: {
            ok: false,
            error: errCode,
            errorCode: errCode,
            reconciled: true,
            reservation: mapReservationRow(row),
          },
        };
      }

      const updatedRes = await client.query<ReservationDbRow>(
        input.target === "SETTLED"
          ? `UPDATE earmark_paypal.reservations
             SET status = 'SETTLED', tx_hash = COALESCE($2, tx_hash), updated_at = NOW()
             WHERE reservation_id::text = $1
             RETURNING reservation_id::text, parent_id, child_agent_id, request_id,
                       amount_minor::text, status, tx_hash, expires_at, created_at, updated_at`
          : `UPDATE earmark_paypal.reservations
             SET status = 'RELEASED', updated_at = NOW()
             WHERE reservation_id::text = $1
             RETURNING reservation_id::text, parent_id, child_agent_id, request_id,
                       amount_minor::text, status, tx_hash, expires_at, created_at, updated_at`,
        input.target === "SETTLED"
          ? [row.reservation_id, input.txHash?.trim() || null]
          : [row.reservation_id],
      );
      await client.query("COMMIT");

      return {
        status: 200,
        body: {
          ok: true,
          idempotentReplay: false,
          reservation: mapReservationRow(updatedRes.rows[0]!),
        },
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await pool?.end().catch(() => {});
  }
}

export function settleHierarchicalReservation(input: {
  reservationId?: string | undefined;
  requestId?: string | undefined;
  txHash?: string | undefined;
}): Promise<ReservationOpResult> {
  return transitionReservation({
    target: "SETTLED",
    reservationId: input.reservationId,
    requestId: input.requestId,
    txHash: input.txHash,
  });
}

export function releaseHierarchicalReservation(input: {
  reservationId?: string | undefined;
  requestId?: string | undefined;
}): Promise<ReservationOpResult> {
  return transitionReservation({
    target: "RELEASED",
    reservationId: input.reservationId,
    requestId: input.requestId,
  });
}

export async function getHierarchicalBudgetStatus(
  parentId: string,
): Promise<ReservationOpResult> {
  let pool: pg.Pool | undefined;
  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureReservationTables(pool);

    const parentRes = await pool.query<{
      parent_id: string;
      parent_cap_minor: string;
    }>(
      `SELECT parent_id, parent_cap_minor::text
       FROM earmark_paypal.parent_mandates
       WHERE parent_id = $1`,
      [parentId],
    );
    const parentRow = parentRes.rows[0];
    if (!parentRow) {
      return {
        status: 404,
        body: { ok: false, error: "PARENT_MANDATE_NOT_FOUND", parentId },
      };
    }

    const swept = await pool.query<{ reservation_id: string }>(
      `UPDATE earmark_paypal.reservations
       SET status = 'EXPIRED', updated_at = NOW()
       WHERE parent_id = $1 AND status = 'RESERVED' AND expires_at <= NOW()
       RETURNING reservation_id`,
      [parentId],
    );
    const expiredReleasedCount = swept.rowCount ?? swept.rows.length;

    const [childrenRes, reservationsRes] = await Promise.all([
      pool.query<{
        child_agent_id: string;
        individual_cap_minor: string;
      }>(
        `SELECT child_agent_id, individual_cap_minor::text
         FROM earmark_paypal.child_agent_caps
         WHERE parent_id = $1
         ORDER BY child_agent_id ASC`,
        [parentId],
      ),
      pool.query<ReservationDbRow>(
        `SELECT reservation_id::text, parent_id, child_agent_id, request_id,
                amount_minor::text, status, tx_hash, expires_at, created_at, updated_at
         FROM earmark_paypal.reservations
         WHERE parent_id = $1
         ORDER BY created_at DESC`,
        [parentId],
      ),
    ]);

    const parentCap = BigInt(parentRow.parent_cap_minor);
    let activeReserved = 0n;
    let settled = 0n;

    const childTotals = new Map<
      string,
      { reserved: bigint; settled: bigint }
    >();
    for (const r of reservationsRes.rows) {
      const amt = BigInt(r.amount_minor);
      const entry = childTotals.get(r.child_agent_id) ?? {
        reserved: 0n,
        settled: 0n,
      };
      if (r.status === "RESERVED") {
        activeReserved += amt;
        entry.reserved += amt;
      } else if (r.status === "SETTLED") {
        settled += amt;
        entry.settled += amt;
      }
      childTotals.set(r.child_agent_id, entry);
    }

    const parentUsed = activeReserved + settled;

    return {
      status: 200,
      body: {
        ok: true,
        parentId: parentRow.parent_id,
        parentCapMinor: parentCap.toString(),
        activeReservedMinor: activeReserved.toString(),
        settledMinor: settled.toString(),
        parentUsedMinor: parentUsed.toString(),
        parentRemainingMinor: clampNonNegative(parentCap - parentUsed),
        expiredReleasedCount,
        children: childrenRes.rows.map((c) => {
          const cap = BigInt(c.individual_cap_minor);
          const usage = childTotals.get(c.child_agent_id) ?? {
            reserved: 0n,
            settled: 0n,
          };
          const used = usage.reserved + usage.settled;
          return {
            childAgentId: c.child_agent_id,
            individualCapMinor: cap.toString(),
            activeReservedMinor: usage.reserved.toString(),
            settledMinor: usage.settled.toString(),
            usedMinor: used.toString(),
            remainingMinor: clampNonNegative(cap - used),
          };
        }),
        reservations: reservationsRes.rows.map(mapReservationRow),
      },
    };
  } finally {
    await pool?.end().catch(() => {});
  }
}
