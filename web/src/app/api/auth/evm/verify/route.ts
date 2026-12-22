import { NextResponse } from "next/server";
import pg from "pg";
import { verifyMessage } from "viem";
import { parseSiweMessage, validateSiweMessage } from "viem/siwe";
import { z } from "zod";
import { getDatabaseUrl } from "../../../../../lib/concordium";
import {
  consumeAuthNonce,
  createSessionToken,
  isSameOriginRequest,
  resolveExpectedSiweOrigin,
  sessionCookieOptions,
  verifyEvmChallengeToken,
} from "../../../../../lib/concordium-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const verifyRequestSchema = z.object({
  message: z.string().min(1).max(4096),
  signature: z
    .string()
    .trim()
    .regex(/^0x[0-9a-fA-F]{130,}$/, "INVALID_SIGNATURE_FORMAT"),
  challengeToken: z.string().min(1).max(2048),
});

export async function POST(request: Request) {
  const expectedOrigin = resolveExpectedSiweOrigin(request);
  if (!expectedOrigin || !isSameOriginRequest(request, expectedOrigin)) {
    return Response.json(
      { error: "INVALID_ORIGIN" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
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

  const parsed = verifyRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      { error: "INVALID_VERIFY_PAYLOAD" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { message, signature, challengeToken } = parsed.data;
  const challenge = verifyEvmChallengeToken(challengeToken);
  if (!challenge) {
    return Response.json(
      { error: "INVALID_OR_EXPIRED_CHALLENGE" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (challenge.domain.toLowerCase() !== expectedOrigin.domain.toLowerCase()) {
    return Response.json(
      { error: "DOMAIN_MISMATCH" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let parsedSiwe: ReturnType<typeof parseSiweMessage>;
  try {
    parsedSiwe = parseSiweMessage(message);
  } catch {
    return Response.json(
      { error: "INVALID_SIWE_MESSAGE" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const siweValid = validateSiweMessage({
    message: parsedSiwe,
    address: challenge.address,
    domain: challenge.domain,
    nonce: challenge.nonce,
  });

  if (
    !siweValid ||
    parsedSiwe.uri !== challenge.uri ||
    parsedSiwe.chainId !== challenge.chainId
  ) {
    return Response.json(
      { error: "INVALID_SIWE_MESSAGE" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let sigValid = false;
  try {
    sigValid = await verifyMessage({
      address: challenge.address,
      message,
      signature: signature as `0x${string}`,
    });
  } catch {
    sigValid = false;
  }

  if (!sigValid) {
    return Response.json(
      { error: "INVALID_SIGNATURE" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let pool: pg.Pool | undefined;
  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    const freshNonce = await consumeAuthNonce(
      pool,
      challenge.nonce,
      new Date(challenge.exp),
    );
    if (!freshNonce) {
      return Response.json(
        { error: "NONCE_REPLAYED" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }
  } catch {
    return Response.json(
      { error: "NONCE_STORE_UNAVAILABLE" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    await pool?.end().catch(() => {});
  }

  const sessionToken = createSessionToken(challenge.address);
  const response = NextResponse.json(
    {
      ok: true,
      authenticated: true,
      ownerAddress: challenge.address,
      walletType: "evm" as const,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
  response.cookies.set({
    ...sessionCookieOptions(),
    value: sessionToken,
  });
  return response;
}
