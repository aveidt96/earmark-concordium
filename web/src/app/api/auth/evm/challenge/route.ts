import { getAddress, isAddress } from "viem";
import { createSiweMessage, generateSiweNonce } from "viem/siwe";
import { z } from "zod";
import {
  createEvmChallengeToken,
  resolveExpectedSiweOrigin,
} from "../../../../../lib/concordium-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_EVM_CHAIN_ID = 84532; // Base Sepolia
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

const challengeRequestSchema = z.object({
  address: z.string().trim().min(1),
  chainId: z.number().int().positive().max(1_000_000_000).optional(),
});

export async function POST(request: Request) {
  const expectedOrigin = resolveExpectedSiweOrigin(request);
  if (!expectedOrigin) {
    return Response.json(
      { error: "INVALID_ORIGIN" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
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

  const parsed = challengeRequestSchema.safeParse(rawBody);
  if (!parsed.success || !isAddress(parsed.data.address, { strict: false })) {
    return Response.json(
      { error: "INVALID_EVM_ADDRESS" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const normalizedAddress = getAddress(parsed.data.address);
  const chainId = parsed.data.chainId ?? DEFAULT_EVM_CHAIN_ID;
  const nonce = generateSiweNonce();
  const issuedAt = new Date();
  const exp = issuedAt.getTime() + CHALLENGE_TTL_MS;
  const expirationTime = new Date(exp);

  const message = createSiweMessage({
    address: normalizedAddress,
    chainId,
    domain: expectedOrigin.domain,
    nonce,
    statement: "Sign in to Earmark Spend Control Firewall",
    uri: expectedOrigin.uri,
    version: "1",
    issuedAt,
    expirationTime,
  });

  try {
    const { challengeToken, expiresAt } = createEvmChallengeToken({
      address: normalizedAddress,
      nonce,
      domain: expectedOrigin.domain,
      uri: expectedOrigin.uri,
      chainId,
      exp,
    });

    return Response.json(
      {
        ok: true,
        message,
        nonce,
        challengeToken,
        expiresAt,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "AUTH_NOT_CONFIGURED" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
