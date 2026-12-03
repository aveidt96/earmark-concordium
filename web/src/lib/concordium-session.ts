import "server-only";
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { cookies } from "next/headers";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";

export const SESSION_COOKIE_NAME = "earmark_session";
export const JUDGE_SANDBOX_OWNER = "judge-sandbox";
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

export function isJudgeSandbox(ownerAddress?: string | null): boolean {
  return ownerAddress === JUDGE_SANDBOX_OWNER;
}

function isValidSessionOwner(ownerAddress: string): boolean {
  return (
    isJudgeSandbox(ownerAddress) || CONCORDIUM_ADDRESS_REGEX.test(ownerAddress)
  );
}

function getHmacKey(purpose: "challenge" | "session"): Buffer {
  const raw =
    process.env.AUTH_SECRET?.trim() ||
    process.env.CONCORDIUM_AGENT_PRIVATE_KEY?.trim() ||
    process.env.CONCORDIUM_SPONSOR_PRIVATE_KEY?.trim() ||
    process.env.DATABASE_URL?.trim();
  if (!raw) {
    throw new Error("MISSING_AUTH_SECRET");
  }
  return createHash("sha256").update(`earmark:${purpose}:v1:${raw}`).digest();
}

function signPayload(payloadB64: string, purpose: "challenge" | "session"): string {
  return createHmac("sha256", getHmacKey(purpose))
    .update(payloadB64)
    .digest("base64url");
}

function verifySignedToken<T>(
  token: string | undefined | null,
  purpose: "challenge" | "session",
): T | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;
  try {
    const expected = signPayload(payloadB64, purpose);
    const a = Buffer.from(sigB64);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

function formatChallengeMessage(
  address: string,
  nonce: string,
  iat: number,
  exp: number,
): string {
  return [
    "Sign in to Earmark Vault",
    `Address: ${address}`,
    `Nonce: ${nonce}`,
    `Issued At: ${new Date(iat).toISOString()}`,
    `Expires At: ${new Date(exp).toISOString()}`,
  ].join("\n");
}

export function createWalletChallenge(address: string): {
  challengeToken: string;
  message: string;
  expiresAt: string;
} {
  if (!CONCORDIUM_ADDRESS_REGEX.test(address)) {
    throw new Error("INVALID_CONCORDIUM_ADDRESS");
  }
  const now = Date.now();
  const exp = now + CHALLENGE_TTL_MS;
  const nonce = randomBytes(16).toString("hex");
  const payload = { address, nonce, iat: now, exp };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = signPayload(payloadB64, "challenge");
  return {
    challengeToken: `${payloadB64}.${sig}`,
    message: formatChallengeMessage(address, nonce, now, exp),
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyWalletChallengeToken(
  challengeToken: string,
  address: string,
): { message: string } | null {
  const payload = verifySignedToken<{
    address?: string;
    nonce?: string;
    iat?: number;
    exp?: number;
  }>(challengeToken, "challenge");
  if (
    !payload ||
    payload.address !== address ||
    typeof payload.nonce !== "string" ||
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number" ||
    Date.now() > payload.exp
  ) {
    return null;
  }
  return {
    message: formatChallengeMessage(
      payload.address,
      payload.nonce,
      payload.iat,
      payload.exp,
    ),
  };
}

export function createSessionToken(ownerAddress: string): string {
  if (!isValidSessionOwner(ownerAddress)) {
    throw new Error("INVALID_CONCORDIUM_ADDRESS");
  }
  const now = Date.now();
  const payload = {
    ownerAddress,
    iat: now,
    exp: now + SESSION_TTL_SECONDS * 1000,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  return `${payloadB64}.${signPayload(payloadB64, "session")}`;
}

export function verifySessionToken(
  token: string | undefined | null,
): string | null {
  const payload = verifySignedToken<{
    ownerAddress?: string;
    exp?: number;
  }>(token, "session");
  if (
    !payload ||
    typeof payload.ownerAddress !== "string" ||
    !isValidSessionOwner(payload.ownerAddress) ||
    typeof payload.exp !== "number" ||
    Date.now() > payload.exp
  ) {
    return null;
  }
  return payload.ownerAddress;
}

export async function getAuthenticatedOwnerAddress(): Promise<string | null> {
  try {
    const store = await cookies();
    const token = store.get(SESSION_COOKIE_NAME)?.value;
    return verifySessionToken(token);
  } catch {
    return null;
  }
}

export function sessionCookieOptions(maxAge = SESSION_TTL_SECONDS) {
  return {
    name: SESSION_COOKIE_NAME,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge,
  };
}
