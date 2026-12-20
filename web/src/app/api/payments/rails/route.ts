import { POLICY_VERSION } from "../../../../lib/concordium-settle-engine";
import { listEnrichedPaymentRails } from "../../../../lib/payment-adapters/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const rails = listEnrichedPaymentRails();
  return Response.json(
    {
      ok: true,
      policyVersion: POLICY_VERSION,
      count: rails.length,
      rails,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
