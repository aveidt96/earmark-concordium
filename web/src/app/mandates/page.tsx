import type { Metadata } from "next";
import pg from "pg";
import {
  ConcordiumMandatesView,
  type ConcordiumMandateRow,
} from "../../components/public-paypal-pages";
import {
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
} from "../../lib/concordium";

export const metadata: Metadata = {
  title: { absolute: "Mandates | Earmark" },
};

export const dynamic = "force-dynamic";

async function loadConcordiumMandates(): Promise<{
  concordiumAgentId: string;
  agentAddress: string;
  mandates: ConcordiumMandateRow[];
}> {
  const { concordiumAgentId, agentAddress } = getPublicConcordiumAgentInfo();
  const mandates: ConcordiumMandateRow[] = [];
  if (!agentAddress) {
    return { concordiumAgentId, agentAddress, mandates };
  }

  let pool: pg.Pool | undefined;
  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    const res = await pool.query<{
      id: string;
      cap_minor: string;
      consumed_minor: string;
      status: string;
      created_at: Date;
    }>(
      `SELECT id::text, cap_minor::text, consumed_minor::text, status, created_at
       FROM earmark_paypal.mandates
       WHERE agent_id = $1
       ORDER BY created_at DESC
       LIMIT 25`,
      [agentAddress],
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

  return { concordiumAgentId, agentAddress, mandates };
}

export default async function Page() {
  const { concordiumAgentId, agentAddress, mandates } =
    await loadConcordiumMandates();
  return (
    <ConcordiumMandatesView
      concordiumAgentId={concordiumAgentId}
      agentAddress={agentAddress}
      mandates={mandates}
    />
  );
}
