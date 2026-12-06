import { getAuthenticatedOwnerAddress } from "../../../../lib/concordium-session";
import {
  executeConcordiumSettle,
  getConcordiumSettlementSnapshot,
  settleBodySchema,
  type SettleBodyInput,
} from "../../../../lib/concordium-settle-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const ownerAddress = await getAuthenticatedOwnerAddress();
  if (!ownerAddress) {
    return Response.json(
      { error: "UNAUTHORIZED" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let input: SettleBodyInput = {};
  try {
    const rawText = await request.text();
    if (rawText.trim()) {
      const parsedBody = settleBodySchema.safeParse(JSON.parse(rawText));
      if (!parsedBody.success) {
        return Response.json(
          { error: "INVALID_SETTLE_INPUT" },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
      input = parsedBody.data;
    }
  } catch {
    return Response.json(
      { error: "INVALID_SETTLE_INPUT" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  return executeConcordiumSettle({
    ownerAddress,
    requestUrl: request.url,
    input,
  });
}

export async function GET() {
  return getConcordiumSettlementSnapshot();
}
