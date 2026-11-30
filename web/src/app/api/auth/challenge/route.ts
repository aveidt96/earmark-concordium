import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import { createWalletChallenge } from "../../../../lib/concordium-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    let body: { address?: unknown };
    try {
      body = (await request.json()) as { address?: unknown };
    } catch {
      return Response.json(
        { error: "INVALID_JSON" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const address =
      typeof body.address === "string" ? body.address.trim() : "";
    if (!CONCORDIUM_ADDRESS_REGEX.test(address)) {
      return Response.json(
        { error: "INVALID_CONCORDIUM_ADDRESS" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const challenge = createWalletChallenge(address);
    return Response.json(
      { ok: true, ...challenge },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "CHALLENGE_CREATE_FAILED";
    return Response.json(
      { error: message },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
