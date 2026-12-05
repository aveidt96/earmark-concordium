import type { Metadata } from "next";
import pg from "pg";
import {
  ConcordiumActivityFeed,
  type ConcordiumActivityEvent,
} from "../../components/public-paypal-pages";
import {
  buildConcordiumTxUrl,
  ensureOwnerAddressColumns,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
} from "../../lib/concordium";
import { getAuthenticatedOwnerAddress } from "../../lib/concordium-session";
import {
  buildMultichainTxUrl,
  getMultichainRailsStatus,
} from "../../lib/x402-router";

export const metadata: Metadata = {
  title: { absolute: "Live Activity | Earmark" },
};

export const dynamic = "force-dynamic";

function shortId(value: string, head = 10, tail = 6): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

async function loadConcordiumActivity(): Promise<{
  concordiumAgentId: string;
  agentAddress: string;
  authenticatedOwnerAddress: string | null;
  events: ConcordiumActivityEvent[];
}> {
  const { concordiumAgentId, agentAddress } = getPublicConcordiumAgentInfo();
  const authenticatedOwnerAddress = await getAuthenticatedOwnerAddress();
  const events: ConcordiumActivityEvent[] = [];
  let pool: pg.Pool | undefined;

  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureOwnerAddressColumns(pool);

    const [attemptsRes, auditRes] = await Promise.all([
      pool.query<{
        id: string;
        mandate_id: string;
        merchant_id: string;
        amount_minor: string;
        state: string;
        network: string | null;
        concordium_tx_hash: string | null;
        concordium_agent_id: string | null;
        cap_minor: string;
        consumed_minor: string;
        created_at: Date;
      }>(
        `SELECT a.id, a.mandate_id, a.merchant_id, a.amount_minor::text,
                a.state, a.network, a.concordium_tx_hash, a.concordium_agent_id,
                m.cap_minor::text, m.consumed_minor::text, a.created_at
         FROM earmark_paypal.attempts a
         JOIN earmark_paypal.mandates m ON m.id = a.mandate_id
         WHERE a.concordium_tx_hash IS NOT NULL
            OR a.concordium_agent_id IS NOT NULL
            OR ($1 <> '' AND m.agent_id = $1)
         ORDER BY a.created_at DESC
         LIMIT 50`,
        [agentAddress],
      ),
      authenticatedOwnerAddress
        ? pool.query<{
            id: string;
            mandate_id: string | null;
            action: string;
            detail: string | null;
            owner_address: string | null;
            created_at: Date;
          }>(
            `SELECT id::text, mandate_id::text, action, detail, owner_address, created_at
             FROM earmark_paypal.audit
             WHERE action IN ('EARMARK_FUNDED', 'EARMARK_DEFUNDED')
               AND owner_address = $1
             ORDER BY created_at DESC
             LIMIT 50`,
            [authenticatedOwnerAddress],
          )
        : Promise.resolve({
            rows: [] as Array<{
              id: string;
              mandate_id: string | null;
              action: string;
              detail: string | null;
              owner_address: string | null;
              created_at: Date;
            }>,
          }),
    ]);

    const seenTxHashes = new Set<string>();

    for (const row of attemptsRes.rows) {
      if (row.concordium_tx_hash) {
        seenTxHashes.add(row.concordium_tx_hash);
      }
      const isSucceeded = row.state === "SUCCEEDED";
      const network = row.network || "concordium-testnet";
      events.push({
        id: `attempt-${row.id}`,
        type: isSucceeded ? "x402 Settlement" : "Blocked",
        tone: isSucceeded ? "success" : "danger",
        amountMinor: row.amount_minor,
        concordiumAgentId: row.concordium_agent_id || concordiumAgentId,
        mandateId: row.mandate_id,
        capMinor: row.cap_minor,
        consumedMinor: row.consumed_minor,
        merchantId: row.merchant_id,
        network,
        ...(!isSucceeded ? { errorCode: row.state } : {}),
        ...(row.concordium_tx_hash
          ? {
              txHash: row.concordium_tx_hash,
              explorerUrl: buildMultichainTxUrl(
                row.concordium_tx_hash,
                network,
              ),
            }
          : {}),
        createdAt: row.created_at.toISOString(),
        detail: `Merchant ${shortId(row.merchant_id, 8, 6)}`,
      });
    }

    for (const row of auditRes.rows) {
      let parsed: {
        amountMinor?: unknown;
        txHash?: unknown;
        concordiumAgentId?: unknown;
        walletAddress?: unknown;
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
      if (txHash && seenTxHashes.has(txHash)) continue;
      if (txHash) seenTxHashes.add(txHash);
      const agentId =
        typeof parsed.concordiumAgentId === "string" &&
        parsed.concordiumAgentId.trim()
          ? parsed.concordiumAgentId.trim()
          : concordiumAgentId;
      const walletAddress =
        row.owner_address ||
        (typeof parsed.walletAddress === "string" && parsed.walletAddress.trim()
          ? parsed.walletAddress.trim()
          : undefined);
      const isFund = row.action === "EARMARK_FUNDED";
      events.push({
        id: `audit-${row.id}`,
        type: isFund ? "Funded Earmark" : "Defunded Earmark",
        tone: isFund ? "info" : "warning",
        amountMinor,
        concordiumAgentId: agentId,
        network: "concordium-testnet",
        ...(walletAddress ? { walletAddress } : {}),
        ...(txHash
          ? {
              txHash,
              explorerUrl: buildConcordiumTxUrl(txHash),
            }
          : {}),
        createdAt: row.created_at.toISOString(),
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

  return { concordiumAgentId, agentAddress, authenticatedOwnerAddress, events };
}

export default async function Page() {
  const { concordiumAgentId, agentAddress, authenticatedOwnerAddress, events } =
    await loadConcordiumActivity();
  const rails = getMultichainRailsStatus();
  return (
    <ConcordiumActivityFeed
      concordiumAgentId={concordiumAgentId}
      agentAddress={agentAddress}
      rails={rails}
      authenticatedOwnerAddress={authenticatedOwnerAddress}
      events={events}
    />
  );
}
