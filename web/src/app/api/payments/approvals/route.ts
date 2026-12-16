import pg from "pg";
import { getDatabaseUrl } from "../../../../lib/concordium";
import { POLICY_VERSION } from "../../../../lib/concordium-settle-engine";
import {
  listOwnerApprovals,
  resolveOperatorOwnerAddress,
} from "../../../../lib/payment-adapters/approvals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const ownerAddress = await resolveOperatorOwnerAddress(request);
  if (!ownerAddress) {
    return Response.json(
      { error: "UNAUTHORIZED", policyVersion: POLICY_VERSION },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const url = new URL(request.url);
  const rawStatus = url.searchParams.get("status")?.trim().toUpperCase();
  const statusFilter: "PENDING" | "ALL" =
    rawStatus === "PENDING" ? "PENDING" : "ALL";
  const rawLimit = Number(url.searchParams.get("limit") ?? "20");
  const limit =
    Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 50
      ? rawLimit
      : 20;

  let pool: pg.Pool | undefined;
  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    const approvals = await listOwnerApprovals(
      pool,
      ownerAddress,
      statusFilter,
      limit,
    );
    return Response.json(
      {
        ok: true,
        policyVersion: POLICY_VERSION,
        ownerAddress,
        filter: statusFilter,
        count: approvals.length,
        approvals,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const message =
      error instanceof Error && !/postgres(ql)?:\/\//i.test(error.message)
        ? error.message.slice(0, 120)
        : "APPROVALS_LIST_FAILED";
    return Response.json(
      { error: message, policyVersion: POLICY_VERSION },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    await pool?.end().catch(() => {});
  }
}
