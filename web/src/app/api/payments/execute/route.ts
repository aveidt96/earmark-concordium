import { resolveOperatorOwnerAddress } from "../../../../lib/payment-adapters/approvals";
import { executeUnifiedPayment } from "../../../../lib/payment-adapters/executor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const ownerAddress = await resolveOperatorOwnerAddress(request);
  if (!ownerAddress) {
    return Response.json(
      { error: "UNAUTHORIZED" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json(
      { error: "INVALID_JSON" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const headerRequestId =
    request.headers.get("idempotency-key")?.trim() ||
    request.headers.get("x-request-id")?.trim() ||
    null;

  const result = await executeUnifiedPayment({
    ownerAddress,
    requestUrl: request.url,
    rawBody,
    headerRequestId,
  });

  return Response.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}
