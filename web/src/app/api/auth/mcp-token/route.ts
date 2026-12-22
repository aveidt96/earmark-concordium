import {
  createSessionToken,
  getAuthenticatedSessionClaims,
  isJudgeSandbox,
  isSameOriginRequest,
  MCP_AGENT_MAX_TTL_SECONDS,
  resolveExpectedSiweOrigin,
  verifySessionTokenClaims,
} from "../../../../lib/concordium-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const expectedOrigin = resolveExpectedSiweOrigin(request);
  if (!expectedOrigin || !isSameOriginRequest(request, expectedOrigin)) {
    return Response.json(
      { error: "INVALID_ORIGIN" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Strictly require an active operator session cookie (never allow Bearer tokens
  // to mint additional tokens).
  const session = await getAuthenticatedSessionClaims();
  if (!session) {
    return Response.json(
      { error: "UNAUTHORIZED" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (session.scope !== "operator") {
    return Response.json(
      {
        error: "OPERATOR_SESSION_REQUIRED",
        detail: "Only a human operator session cookie can mint an mcp-agent token.",
      },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const token = createSessionToken(session.ownerAddress, {
      scope: "mcp-agent",
      ttlSeconds: MCP_AGENT_MAX_TTL_SECONDS,
    });
    const claims = verifySessionTokenClaims(token);
    const expiresAt = new Date(
      claims?.exp ?? Date.now() + MCP_AGENT_MAX_TTL_SECONDS * 1000,
    ).toISOString();

    return Response.json(
      {
        ok: true,
        token,
        scope: "mcp-agent" as const,
        expiresAt,
        readOnlySandbox: isJudgeSandbox(session.ownerAddress),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "TOKEN_MINT_FAILED" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
