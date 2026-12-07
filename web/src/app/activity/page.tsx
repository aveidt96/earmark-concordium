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
        tool_id: string | null;
        category: string | null;
        request_id: string | null;
        policy_version: string | null;
        record: {
          x402Tool?: {
            toolName?: string;
            summary?: string | null;
            decisionSummary?: string | null;
          };
        } | null;
        concordium_tx_hash: string | null;
        concordium_agent_id: string | null;
        cap_minor: string;
        consumed_minor: string;
        created_at: Date;
      }>(
        `SELECT a.id, a.mandate_id, a.merchant_id, a.amount_minor::text,
                a.state, a.network, a.tool_id, a.category, a.request_id, a.policy_version, a.record,
                a.concordium_tx_hash, a.concordium_agent_id,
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
      pool.query<{
        id: string;
        mandate_id: string | null;
        action: string;
        detail: string | null;
        owner_address: string | null;
        cap_minor: string | null;
        consumed_minor: string | null;
        created_at: Date;
      }>(
        `SELECT au.id::text, au.mandate_id::text, au.action, au.detail, au.owner_address,
                m.cap_minor::text AS cap_minor, m.consumed_minor::text AS consumed_minor,
                au.created_at
         FROM earmark_paypal.audit au
         LEFT JOIN earmark_paypal.mandates m ON m.id = au.mandate_id
         WHERE (
           au.action IN ('EARMARK_FUNDED', 'EARMARK_DEFUNDED')
           AND $1::text IS NOT NULL
           AND au.owner_address = $1
         ) OR (
           au.action = 'CONCORDIUM_X402_BLOCKED'
           AND (
             ($1::text IS NOT NULL AND au.owner_address = $1)
             OR ($1::text IS NULL AND au.owner_address = 'judge-sandbox')
           )
         )
         ORDER BY au.created_at DESC
         LIMIT 50`,
        [authenticatedOwnerAddress],
      ),
    ]);

    const seenTxHashes = new Set<string>();

    for (const row of attemptsRes.rows) {
      if (row.concordium_tx_hash) {
        seenTxHashes.add(row.concordium_tx_hash);
      }
      const isSucceeded = row.state === "SUCCEEDED";
      const network = row.network || "concordium-testnet";
      const toolMeta = row.record?.x402Tool;
      const toolLabel = toolMeta?.toolName || row.tool_id;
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
        ...(row.tool_id ? { toolId: row.tool_id } : {}),
        ...(row.category ? { category: row.category } : {}),
        ...(row.request_id ? { requestId: row.request_id } : {}),
        ...(row.policy_version ? { policyVersion: row.policy_version } : {}),
        ...(toolMeta?.decisionSummary
          ? { decisionSummary: toolMeta.decisionSummary }
          : {}),
        ...(toolMeta?.summary ? { toolSummary: toolMeta.summary } : {}),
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
        detail: toolLabel
          ? `${toolLabel} · Merchant ${shortId(row.merchant_id, 8, 6)}`
          : `Merchant ${shortId(row.merchant_id, 8, 6)}`,
      });
    }

    for (const row of auditRes.rows) {
      let parsed: {
        amountMinor?: unknown;
        txHash?: unknown;
        concordiumAgentId?: unknown;
        walletAddress?: unknown;
        requestId?: unknown;
        policyVersion?: unknown;
        toolId?: unknown;
        toolName?: unknown;
        category?: unknown;
        merchantId?: unknown;
        network?: unknown;
        reason?: unknown;
        decisionSummary?: unknown;
      } = {};
      if (row.detail) {
        try {
          parsed = JSON.parse(row.detail) as typeof parsed;
        } catch {
          // Ignore non-JSON detail text.
        }
      }

      if (row.action === "CONCORDIUM_X402_BLOCKED") {
        const requestId =
          typeof parsed.requestId === "string" && parsed.requestId.trim()
            ? parsed.requestId.trim()
            : undefined;
        const policyVersion =
          typeof parsed.policyVersion === "string" &&
          parsed.policyVersion.trim()
            ? parsed.policyVersion.trim()
            : undefined;
        const toolId =
          typeof parsed.toolId === "string" && parsed.toolId.trim()
            ? parsed.toolId.trim()
            : undefined;
        const toolName =
          typeof parsed.toolName === "string" && parsed.toolName.trim()
            ? parsed.toolName.trim()
            : toolId;
        const category =
          typeof parsed.category === "string" && parsed.category.trim()
            ? parsed.category.trim()
            : undefined;
        const reason =
          typeof parsed.reason === "string" && parsed.reason.trim()
            ? parsed.reason.trim()
            : "SPENDING_POLICY_REJECTED";
        const amountMinor =
          typeof parsed.amountMinor === "string" &&
          /^\d+$/.test(parsed.amountMinor)
            ? parsed.amountMinor
            : "0";
        const merchantId =
          typeof parsed.merchantId === "string" && parsed.merchantId.trim()
            ? parsed.merchantId.trim()
            : undefined;
        const network =
          typeof parsed.network === "string" && parsed.network.trim()
            ? parsed.network.trim()
            : "concordium-testnet";
        const decisionSummary =
          typeof parsed.decisionSummary === "string" &&
          parsed.decisionSummary.trim()
            ? parsed.decisionSummary.trim()
            : undefined;
        events.push({
          id: `audit-${row.id}`,
          type: "Blocked",
          tone: "danger",
          amountMinor,
          concordiumAgentId: concordiumAgentId,
          ...(row.mandate_id ? { mandateId: row.mandate_id } : {}),
          ...(row.cap_minor ? { capMinor: row.cap_minor } : {}),
          ...(row.consumed_minor ? { consumedMinor: row.consumed_minor } : {}),
          ...(merchantId ? { merchantId } : {}),
          network,
          errorCode: reason,
          ...(requestId ? { requestId } : {}),
          ...(policyVersion ? { policyVersion } : {}),
          ...(toolId ? { toolId } : {}),
          ...(category ? { category } : {}),
          ...(decisionSummary ? { decisionSummary } : {}),
          createdAt: row.created_at.toISOString(),
          detail: toolName ? `${toolName} · ${reason}` : reason,
        });
        continue;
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
