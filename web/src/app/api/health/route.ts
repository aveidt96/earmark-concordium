import pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import {
  getConcordiumAccountBalanceMicroCcd,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
  getPublicConcordiumSponsorAddress,
  isSponsorLowGas,
  SPONSOR_LOW_GAS_THRESHOLD_MICRO_CCD,
} from "../../../lib/concordium";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function safeReason(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const line = error.message.split("\n")[0]?.trim() || "";
  if (!line || /postgres(ql)?:\/\//i.test(line)) return fallback;
  return line.slice(0, 120);
}

export async function GET() {
  const checkedAt = new Date().toISOString();
  const { agentAddress } = getPublicConcordiumAgentInfo();
  const sponsorAddress = getPublicConcordiumSponsorAddress();

  const dbCheck = (async (): Promise<{
    ok: boolean;
    latencyMs: number;
    error?: string;
  }> => {
    const started = Date.now();
    let pool: pg.Pool | undefined;
    try {
      pool = new pg.Pool({
        connectionString: getDatabaseUrl(),
        connectionTimeoutMillis: 4000,
      });
      await pool.query("SELECT 1");
      return { ok: true, latencyMs: Date.now() - started };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: safeReason(error, "DATABASE_UNREACHABLE"),
      };
    } finally {
      await pool?.end().catch(() => {});
    }
  })();

  const agentCheck = (async (): Promise<{
    ok: boolean;
    address: string;
    balanceMicroCcd?: string;
    error?: string;
  }> => {
    if (!agentAddress || !CONCORDIUM_ADDRESS_REGEX.test(agentAddress)) {
      return {
        ok: false,
        address: agentAddress,
        error: "INVALID_OR_MISSING_AGENT_ADDRESS",
      };
    }
    try {
      const balanceMicroCcd =
        await getConcordiumAccountBalanceMicroCcd(agentAddress);
      return { ok: true, address: agentAddress, balanceMicroCcd };
    } catch (error) {
      return {
        ok: false,
        address: agentAddress,
        error: safeReason(error, "AGENT_WALLET_UNREACHABLE"),
      };
    }
  })();

  const sponsorCheck = (async (): Promise<{
    ok: boolean;
    address: string;
    balanceMicroCcd?: string;
    thresholdMicroCcd: string;
    lowGas: boolean;
    error?: string;
  }> => {
    const thresholdMicroCcd = SPONSOR_LOW_GAS_THRESHOLD_MICRO_CCD.toString();
    if (!sponsorAddress || !CONCORDIUM_ADDRESS_REGEX.test(sponsorAddress)) {
      return {
        ok: false,
        address: sponsorAddress,
        thresholdMicroCcd,
        lowGas: true,
        error: "INVALID_OR_MISSING_SPONSOR_ADDRESS",
      };
    }
    try {
      const balanceMicroCcd =
        await getConcordiumAccountBalanceMicroCcd(sponsorAddress);
      const lowGas = isSponsorLowGas(balanceMicroCcd);
      return {
        ok: !lowGas,
        address: sponsorAddress,
        balanceMicroCcd,
        thresholdMicroCcd,
        lowGas,
      };
    } catch (error) {
      return {
        ok: false,
        address: sponsorAddress,
        thresholdMicroCcd,
        lowGas: false,
        error: safeReason(error, "SPONSOR_WALLET_UNREACHABLE"),
      };
    }
  })();

  const [database, agentWallet, sponsorGas] = await Promise.all([
    dbCheck,
    agentCheck,
    sponsorCheck,
  ]);

  const status: "ok" | "degraded" =
    database.ok && agentWallet.ok && sponsorGas.ok ? "ok" : "degraded";

  return Response.json(
    {
      status,
      checkedAt,
      checks: {
        database,
        agentWallet,
        sponsorGas,
      },
    },
    {
      status: status === "ok" ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
