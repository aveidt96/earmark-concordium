import type { Metadata } from "next";
import pg from "pg";
import {
  ConcordiumMandatesView,
  type ConcordiumMandateRow,
} from "../../components/public-paypal-pages";
import {
  ensureOwnerAddressColumns,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
} from "../../lib/concordium";
import { getAuthenticatedOwnerAddress } from "../../lib/concordium-session";
import { getMultichainRailsStatus } from "../../lib/x402-router";

export const metadata: Metadata = {
  title: { absolute: "Mandates | Earmark" },
};

export const dynamic = "force-dynamic";

async function loadConcordiumMandates(): Promise<{
  concordiumAgentId: string;
  agentAddress: string;
  authenticatedOwnerAddress: string | null;
  mandates: ConcordiumMandateRow[];
}> {
  const { concordiumAgentId, agentAddress } = getPublicConcordiumAgentInfo();
  const authenticatedOwnerAddress = await getAuthenticatedOwnerAddress();
  const mandates: ConcordiumMandateRow[] = [];
  if (!authenticatedOwnerAddress) {
    return {
      concordiumAgentId,
      agentAddress,
      authenticatedOwnerAddress: null,
      mandates,
    };
  }

  let pool: pg.Pool | undefined;
  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureOwnerAddressColumns(pool);
    const res = await pool.query<{
      id: string;
      cap_minor: string;
      consumed_minor: string;
      status: string;
      created_at: Date;
    }>(
      `SELECT id::text, cap_minor::text, consumed_minor::text, status, created_at
       FROM earmark_paypal.mandates
       WHERE owner_address = $1
       ORDER BY created_at DESC
       LIMIT 25`,
      [authenticatedOwnerAddress],
    );
    for (const row of res.rows) {
      mandates.push({
        id: row.id,
        capMinor: row.cap_minor,
        consumedMinor: row.consumed_minor,
        status: row.status,
        createdAt: row.created_at.toISOString(),
      });
    }
  } catch {
    // Render empty state cleanly if DB is temporarily unreachable.
  } finally {
    await pool?.end().catch(() => {});
  }

  return {
    concordiumAgentId,
    agentAddress,
    authenticatedOwnerAddress,
    mandates,
  };
}

export default async function Page() {
  const {
    concordiumAgentId,
    agentAddress,
    authenticatedOwnerAddress,
    mandates,
  } = await loadConcordiumMandates();
  const rails = getMultichainRailsStatus();
  return (
    <ConcordiumMandatesView
      concordiumAgentId={concordiumAgentId}
      agentAddress={agentAddress}
      rails={rails}
      authenticatedOwnerAddress={authenticatedOwnerAddress}
      mandates={mandates}
    />
  );
}
