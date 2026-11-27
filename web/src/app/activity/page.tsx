import type { Metadata } from "next";
import Link from "next/link";
import pg from "pg";
import {
  buildConcordiumTxUrl,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
} from "../../lib/concordium";

export const metadata: Metadata = {
  title: { absolute: "Live Activity | Earmark" },
};

export const dynamic = "force-dynamic";

type LedgerEventType =
  | "x402 Settlement"
  | "Funded Earmark"
  | "Defunded Earmark"
  | "Blocked";

interface ConcordiumActivityEvent {
  id: string;
  type: LedgerEventType;
  tone: "success" | "info" | "warning" | "danger";
  amountMinor: string;
  concordiumAgentId: string;
  txHash?: string;
  explorerUrl?: string;
  createdAt: string;
  detail?: string;
}

function formatCcd(microCcd: string): string {
  if (!/^\d+$/.test(microCcd)) return "— CCD";
  const value = BigInt(microCcd);
  const whole = value / 1_000_000n;
  const frac = (value % 1_000_000n).toString().padStart(6, "0").slice(0, 4);
  return `${whole.toString()}.${frac} CCD`;
}

function shortId(value: string, head = 10, tail = 6): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

async function loadConcordiumActivity(): Promise<{
  concordiumAgentId: string;
  events: ConcordiumActivityEvent[];
}> {
  const { concordiumAgentId, agentAddress } = getPublicConcordiumAgentInfo();
  const events: ConcordiumActivityEvent[] = [];
  let pool: pg.Pool | undefined;

  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    const [attemptsRes, auditRes, mandatesRes] = await Promise.all([
      pool.query<{
        id: string;
        mandate_id: string;
        merchant_id: string;
        amount_minor: string;
        state: string;
        concordium_tx_hash: string | null;
        concordium_agent_id: string | null;
        created_at: Date;
      }>(
        `SELECT a.id, a.mandate_id, a.merchant_id, a.amount_minor::text,
                a.state, a.concordium_tx_hash, a.concordium_agent_id, a.created_at
         FROM earmark_paypal.attempts a
         JOIN earmark_paypal.mandates m ON m.id = a.mandate_id
         WHERE a.concordium_tx_hash IS NOT NULL
            OR a.concordium_agent_id IS NOT NULL
            OR ($1 <> '' AND m.agent_id = $1)
         ORDER BY a.created_at DESC
         LIMIT 50`,
        [agentAddress],
      ),
      pool.query<{
        id: string;
        mandate_id: string | null;
        action: string;
        detail: string | null;
        created_at: Date;
      }>(
        `SELECT id::text, mandate_id::text, action, detail, created_at
         FROM earmark_paypal.audit
         WHERE action IN ('EARMARK_FUNDED', 'EARMARK_DEFUNDED')
         ORDER BY created_at DESC
         LIMIT 50`,
      ),
      agentAddress
        ? pool.query<{
            id: string;
            cap_minor: string;
            consumed_minor: string;
            status: string;
            created_at: Date;
          }>(
            `SELECT id::text, cap_minor::text, consumed_minor::text, status, created_at
             FROM earmark_paypal.mandates
             WHERE agent_id = $1
             ORDER BY created_at ASC`,
            [agentAddress],
          )
        : Promise.resolve({
            rows: [] as Array<{
              id: string;
              cap_minor: string;
              consumed_minor: string;
              status: string;
              created_at: Date;
            }>,
          }),
    ]);

    const attemptMandateIds = new Set<string>();
    const seenTxHashes = new Set<string>();

    for (const row of attemptsRes.rows) {
      attemptMandateIds.add(row.mandate_id);
      if (row.concordium_tx_hash) {
        seenTxHashes.add(row.concordium_tx_hash);
      }
      const isSucceeded = row.state === "SUCCEEDED";
      events.push({
        id: `attempt-${row.id}`,
        type: isSucceeded ? "x402 Settlement" : "Blocked",
        tone: isSucceeded ? "success" : "danger",
        amountMinor: row.amount_minor,
        concordiumAgentId: row.concordium_agent_id || concordiumAgentId,
        ...(row.concordium_tx_hash
          ? {
              txHash: row.concordium_tx_hash,
              explorerUrl: buildConcordiumTxUrl(row.concordium_tx_hash),
            }
          : {}),
        createdAt: row.created_at.toISOString(),
        detail: `Merchant ${shortId(row.merchant_id, 8, 6)}`,
      });
    }

    const auditByMandateId = new Map<
      string,
      {
        id: string;
        action: string;
        amountMinor?: string;
        txHash?: string;
        concordiumAgentId?: string;
        createdAt: string;
      }
    >();
    const parsedAudits: Array<{
      id: string;
      mandateId: string | null;
      action: string;
      amountMinor: string;
      txHash?: string;
      concordiumAgentId: string;
      createdAt: string;
    }> = [];

    for (const row of auditRes.rows) {
      let parsed: {
        amountMinor?: unknown;
        txHash?: unknown;
        concordiumAgentId?: unknown;
      } = {};
      if (row.detail) {
        try {
          parsed = JSON.parse(row.detail) as typeof parsed;
        } catch {
          // Ignore non-JSON detail text.
        }
      }
      const amountMinor =
        typeof parsed.amountMinor === "string" &&
        /^\d+$/.test(parsed.amountMinor)
          ? parsed.amountMinor
          : "0";
      const txHash =
        typeof parsed.txHash === "string" && parsed.txHash.trim()
          ? parsed.txHash.trim()
          : undefined;
      const agentId =
        typeof parsed.concordiumAgentId === "string" &&
        parsed.concordiumAgentId.trim()
          ? parsed.concordiumAgentId.trim()
          : concordiumAgentId;
      const entry = {
        id: row.id,
        mandateId: row.mandate_id,
        action: row.action,
        amountMinor,
        ...(txHash ? { txHash } : {}),
        concordiumAgentId: agentId,
        createdAt: row.created_at.toISOString(),
      };
      parsedAudits.push(entry);
      if (row.mandate_id && !auditByMandateId.has(row.mandate_id)) {
        auditByMandateId.set(row.mandate_id, entry);
      }
    }

    const consumedAuditIds = new Set<string>();
    let prevAvailable = 1_000_000n;

    for (const mandate of mandatesRes.rows) {
      const cap = BigInt(mandate.cap_minor);
      const consumed = BigInt(mandate.consumed_minor);
      const nextAvailable =
        mandate.status === "CLOSED"
          ? 0n
          : cap > consumed
            ? cap - consumed
            : 0n;

      if (attemptMandateIds.has(mandate.id)) {
        prevAvailable = nextAvailable;
        continue;
      }

      const auditMatch = auditByMandateId.get(mandate.id);
      if (auditMatch) {
        consumedAuditIds.add(auditMatch.id);
        if (auditMatch.txHash && seenTxHashes.has(auditMatch.txHash)) {
          prevAvailable = nextAvailable;
          continue;
        }
        if (auditMatch.txHash) seenTxHashes.add(auditMatch.txHash);
        const isFund = auditMatch.action === "EARMARK_FUNDED";
        events.push({
          id: `audit-${auditMatch.id}`,
          type: isFund ? "Funded Earmark" : "Defunded Earmark",
          tone: isFund ? "info" : "warning",
          amountMinor: auditMatch.amountMinor || "0",
          concordiumAgentId: auditMatch.concordiumAgentId || concordiumAgentId,
          ...(auditMatch.txHash
            ? {
                txHash: auditMatch.txHash,
                explorerUrl: buildConcordiumTxUrl(auditMatch.txHash),
              }
            : {}),
          createdAt: auditMatch.createdAt,
        });
      } else {
        const delta = nextAvailable - prevAvailable;
        if (delta !== 0n) {
          const isFund = delta > 0n;
          events.push({
            id: `mandate-${mandate.id}`,
            type: isFund ? "Funded Earmark" : "Defunded Earmark",
            tone: isFund ? "info" : "warning",
            amountMinor: (isFund ? delta : -delta).toString(),
            concordiumAgentId,
            createdAt: mandate.created_at.toISOString(),
          });
        }
      }
      prevAvailable = nextAvailable;
    }

    for (const auditRow of parsedAudits) {
      if (consumedAuditIds.has(auditRow.id)) continue;
      if (auditRow.txHash && seenTxHashes.has(auditRow.txHash)) continue;
      if (auditRow.txHash) seenTxHashes.add(auditRow.txHash);
      const isFund = auditRow.action === "EARMARK_FUNDED";
      events.push({
        id: `audit-${auditRow.id}`,
        type: isFund ? "Funded Earmark" : "Defunded Earmark",
        tone: isFund ? "info" : "warning",
        amountMinor: auditRow.amountMinor,
        concordiumAgentId: auditRow.concordiumAgentId,
        ...(auditRow.txHash
          ? {
              txHash: auditRow.txHash,
              explorerUrl: buildConcordiumTxUrl(auditRow.txHash),
            }
          : {}),
        createdAt: auditRow.createdAt,
      });
    }

    events.sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
  } catch {
    // Render empty state cleanly if DB is temporarily unreachable.
  } finally {
    await pool?.end().catch(() => {});
  }

  return { concordiumAgentId, events };
}

export default async function Page() {
  const { concordiumAgentId, events } = await loadConcordiumActivity();

  return (
    <main id="main" className="page-shell">
      <header className="page-heading">
        <div>
          <h1>Activity</h1>
          <p>
            Concordium x402 settlements, Earmark funding and defunding, and
            policy blocks.
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          {concordiumAgentId ? (
            <span
              className="badge success"
              style={{
                background: "#fff",
                border: "1px solid #e4e6e0",
                padding: "8px 14px",
                fontSize: "13px",
              }}
            >
              <span
                className="status-dot"
                style={{ background: "#0e8f6a" }}
                aria-hidden="true"
              />
              CIS-8004 · {shortId(concordiumAgentId, 10, 6)}
            </span>
          ) : null}
          <Link
            href="/"
            style={{
              background: "#fff",
              border: "1px solid #e4e6e0",
              borderRadius: "999px",
              padding: "8px 14px",
              fontSize: "13.5px",
              fontWeight: 500,
              color: "#11161c",
              textDecoration: "none",
            }}
          >
            Back to checkout
          </Link>
        </div>
      </header>

      <section className="glass" aria-label="Concordium activity ledger">
        {events.length === 0 ? (
          <p style={{ margin: 0, color: "#5b6470" }}>
            No Concordium activity recorded yet.
          </p>
        ) : (
          <div style={{ display: "grid", gap: "12px" }}>
            {events.map((event) => (
              <article
                key={event.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "12px 18px",
                  padding: "14px 16px",
                  borderRadius: "14px",
                  border: "1px solid #e4e6e0",
                  background: "#f9f9f7",
                }}
              >
                <div style={{ display: "grid", gap: "6px", minWidth: 0 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "8px",
                    }}
                  >
                    <span className={`badge ${event.tone}`}>{event.type}</span>
                    <strong
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "14.5px",
                        color: "#11161c",
                      }}
                    >
                      {event.type === "Funded Earmark"
                        ? "+"
                        : event.type === "Defunded Earmark" ||
                            event.type === "x402 Settlement"
                          ? "-"
                          : ""}
                      {formatCcd(event.amountMinor)}
                    </strong>
                    <span
                      style={{
                        fontSize: "12px",
                        fontFamily: "var(--font-mono)",
                        color: "#5b6470",
                      }}
                    >
                      ({event.amountMinor} microCCD)
                    </span>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "10px",
                      fontSize: "12.5px",
                      color: "#5b6470",
                    }}
                  >
                    <span>{formatTimestamp(event.createdAt)}</span>
                    {event.concordiumAgentId ? (
                      <span>
                        Agent:{" "}
                        <code className="hash">
                          {shortId(event.concordiumAgentId, 12, 8)}
                        </code>
                      </span>
                    ) : null}
                    {event.detail ? <span>{event.detail}</span> : null}
                  </div>
                </div>
                <div>
                  {event.explorerUrl && event.txHash ? (
                    <a
                      href={event.explorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hash"
                      style={{ fontSize: "13px", fontWeight: 500 }}
                    >
                      Tx {shortId(event.txHash, 8, 6)} ↗
                    </a>
                  ) : (
                    <span style={{ fontSize: "12px", color: "#5b6470" }}>
                      Allowance ledger
                    </span>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
