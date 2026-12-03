import { NextResponse } from "next/server";
import type { AccountTransactionSignature } from "@concordium/web-sdk";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import { verifyWalletMessageSignature } from "../../../../lib/concordium";
import {
  createSessionToken,
  sessionCookieOptions,
  verifyWalletChallengeToken,
} from "../../../../lib/concordium-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isAccountSignature(value: unknown): value is AccountTransactionSignature {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return false;
  for (const [credIdx, credSig] of entries) {
    if (!/^\d+$/.test(credIdx)) return false;
    if (!credSig || typeof credSig !== "object" || Array.isArray(credSig)) {
      return false;
    }
    const keyEntries = Object.entries(credSig as Record<string, unknown>);
    if (keyEntries.length === 0) return false;
    for (const [keyIdx, hexSig] of keyEntries) {
      if (!/^\d+$/.test(keyIdx)) return false;
      if (typeof hexSig !== "string" || !/^[0-9a-fA-F]{128}$/.test(hexSig)) {
        return false;
      }
    }
  }
  return true;
}

export async function POST(request: Request) {
  try {
    let body: {
      address?: unknown;
      challengeToken?: unknown;
      signature?: unknown;
    };
    try {
      body = (await request.json()) as {
        address?: unknown;
        challengeToken?: unknown;
        signature?: unknown;
      };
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

    const challengeToken =
      typeof body.challengeToken === "string" ? body.challengeToken.trim() : "";
    if (!challengeToken) {
      return Response.json(
        { error: "MISSING_CHALLENGE_TOKEN" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (!isAccountSignature(body.signature)) {
      return Response.json(
        { error: "INVALID_SIGNATURE_FORMAT" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const verifiedChallenge = verifyWalletChallengeToken(
      challengeToken,
      address,
    );
    if (!verifiedChallenge) {
      return Response.json(
        { error: "INVALID_OR_EXPIRED_CHALLENGE" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    const valid = await verifyWalletMessageSignature(
      address,
      verifiedChallenge.message,
      body.signature,
    );
    if (!valid) {
      return Response.json(
        { error: "INVALID_WALLET_SIGNATURE" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    const token = createSessionToken(address);
    const response = NextResponse.json(
      { ok: true, ownerAddress: address },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
    response.cookies.set({
      ...sessionCookieOptions(),
      value: token,
    });
    return response;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "SIGNATURE_VERIFICATION_FAILED";
    return Response.json(
      { error: message },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
