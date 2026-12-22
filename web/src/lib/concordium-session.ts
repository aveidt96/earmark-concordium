import "server-only";
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { cookies } from "next/headers";
import type pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import { getAddress, isAddress } from "viem";

export const SESSION_COOKIE_NAME = "earmark_session";
export const JUDGE_SANDBOX_OWNER = "judge-sandbox";
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

export function isJudgeSandbox(ownerAddress?: string | null): boolean {
  return ownerAddress === JUDGE_SANDBOX_OWNER;
}

export function isEvmAddress(value?: string | null): boolean {
  if (!value || typeof value !== "string") return false;
  return isAddress(value.trim(), { strict: false });
}

export function normalizeSessionOwner(value?: string | null): string | null {
  if (!value || typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (isJudgeSandbox(trimmed)) return JUDGE_SANDBOX_OWNER;
  if (CONCORDIUM_ADDRESS_REGEX.test(trimmed)) return trimmed;
  if (isAddress(trimmed, { strict: false })) {
    try {
      return getAddress(trimmed);
    } catch {
      return null;
    }
  }
  return null;
}

export function isValidSessionOwner(ownerAddress: string): boolean {
  return normalizeSessionOwner(ownerAddress) !== null;
}

type HmacPurpose = "challenge" | "session" | "evm-challenge";

function getHmacKey(purpose: HmacPurpose): Buffer {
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

function signPayload(payloadB64: string, purpose: HmacPurpose): string {
  return createHmac("sha256", getHmacKey(purpose))
    .update(payloadB64)
    .digest("base64url");
}

function verifySignedToken<T>(
  token: string | undefined | null,
  purpose: HmacPurpose,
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

export interface EvmChallengePayload {
  address: `0x${string}`;
  nonce: string;
  domain: string;
  uri: string;
  chainId: number;
  exp: number;
}

export function createEvmChallengeToken(input: {
  address: string;
  nonce: string;
  domain: string;
  uri: string;
  chainId: number;
  exp?: number;
}): { challengeToken: string; expiresAt: string; exp: number } {
  if (!isEvmAddress(input.address)) {
    throw new Error("INVALID_EVM_ADDRESS");
  }
  const normalizedAddress = getAddress(input.address.trim());
  const exp =
    typeof input.exp === "number" && Number.isFinite(input.exp)
      ? input.exp
      : Date.now() + CHALLENGE_TTL_MS;
  const payload: EvmChallengePayload = {
    address: normalizedAddress,
    nonce: input.nonce,
    domain: input.domain,
    uri: input.uri,
    chainId: input.chainId,
    exp,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = signPayload(payloadB64, "evm-challenge");
  return {
    challengeToken: `${payloadB64}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
    exp,
  };
}

export function verifyEvmChallengeToken(
  token: string | undefined | null,
  nowMs = Date.now(),
): EvmChallengePayload | null {
  const payload = verifySignedToken<Partial<EvmChallengePayload>>(
    token,
    "evm-challenge",
  );
  if (
    !payload ||
    typeof payload.address !== "string" ||
    !isEvmAddress(payload.address) ||
    typeof payload.nonce !== "string" ||
    payload.nonce.length < 8 ||
    typeof payload.domain !== "string" ||
    payload.domain.length === 0 ||
    typeof payload.uri !== "string" ||
    payload.uri.length === 0 ||
    typeof payload.chainId !== "number" ||
    !Number.isInteger(payload.chainId) ||
    payload.chainId <= 0 ||
    typeof payload.exp !== "number" ||
    !Number.isFinite(payload.exp) ||
    nowMs > payload.exp
  ) {
    return null;
  }
  return {
    address: getAddress(payload.address),
    nonce: payload.nonce,
    domain: payload.domain,
    uri: payload.uri,
    chainId: payload.chainId,
    exp: payload.exp,
  };
}

const PRODUCTION_SIWE_HOST = "earmark-concordium.vercel.app";
const VERCEL_PREVIEW_HOST_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/i;
const LOCAL_HOST_REGEX = /^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i;

function getExtraAllowedHosts(): Set<string> {
  const raw = process.env.EARMARK_ALLOWED_ORIGINS?.trim();
  const hosts = new Set<string>();
  if (!raw) return hosts;
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      const parsed = trimmed.includes("://")
        ? new URL(trimmed)
        : new URL(`https://${trimmed}`);
      if (parsed.host) {
        hosts.add(parsed.host.toLowerCase());
      }
    } catch {
      // Ignore malformed env entries rather than opening wildcard hosts.
    }
  }
  return hosts;
}

function isAllowedSiweHost(host: string): boolean {
  const lower = host.trim().toLowerCase();
  if (!lower || /[\s/@\\]/.test(lower)) return false;
  if (lower === PRODUCTION_SIWE_HOST) return true;
  if (VERCEL_PREVIEW_HOST_REGEX.test(lower)) return true;
  if (LOCAL_HOST_REGEX.test(lower)) return true;
  return getExtraAllowedHosts().has(lower);
}

export function resolveExpectedSiweOrigin(
  request: Request,
): { domain: string; uri: string } | null {
  const forwardedHost = request.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim();
  const headerHost = request.headers.get("host")?.split(",")[0]?.trim();
  let urlHost = "";
  let urlProto = "https";
  try {
    const parsed = new URL(request.url);
    urlHost = parsed.host;
    urlProto = parsed.protocol.replace(/:$/, "") || "https";
  } catch {
    // Fallback to headers only.
  }

  const host = (forwardedHost || headerHost || urlHost).trim().toLowerCase();
  if (!isAllowedSiweHost(host)) {
    return null;
  }

  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const isLocal = LOCAL_HOST_REGEX.test(host);
  const proto = isLocal
    ? forwardedProto === "https" || urlProto === "https"
      ? "https"
      : "http"
    : "https";

  return {
    domain: host,
    uri: `${proto}://${host}`,
  };
}

export function isSameOriginRequest(
  request: Request,
  expected: { domain: string; uri: string },
): boolean {
  const originHeader = request.headers.get("origin")?.trim();
  if (originHeader) {
    try {
      const parsed = new URL(originHeader);
      return parsed.host.toLowerCase() === expected.domain.toLowerCase();
    } catch {
      return false;
    }
  }
  const refererHeader = request.headers.get("referer")?.trim();
  if (refererHeader) {
    try {
      const parsed = new URL(refererHeader);
      return parsed.host.toLowerCase() === expected.domain.toLowerCase();
    } catch {
      return false;
    }
  }
  return false;
}

let authNoncesTableReady: Promise<void> | null = null;

function ensureAuthNoncesTable(pool: pg.Pool): Promise<void> {
  if (!authNoncesTableReady) {
    authNoncesTableReady = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS earmark_paypal.auth_nonces (
          nonce text PRIMARY KEY,
          expires_at timestamptz NOT NULL
        )
      `);
    })().catch((err) => {
      authNoncesTableReady = null;
      throw err;
    });
  }
  return authNoncesTableReady;
}

export async function consumeAuthNonce(
  pool: pg.Pool,
  nonce: string,
  expiresAt: Date,
): Promise<boolean> {
  await ensureAuthNoncesTable(pool);
  await pool.query(
    `DELETE FROM earmark_paypal.auth_nonces WHERE expires_at < NOW()`,
  );
  const res = await pool.query<{ nonce: string }>(
    `INSERT INTO earmark_paypal.auth_nonces (nonce, expires_at)
     VALUES ($1, $2)
     ON CONFLICT (nonce) DO NOTHING
     RETURNING nonce`,
    [nonce, expiresAt.toISOString()],
  );
  return Boolean(res.rows[0]?.nonce);
}

export type SessionScope = "operator" | "mcp-agent";

export interface SessionTokenClaims {
  ownerAddress: string;
  scope: SessionScope;
  exp: number;
}

export const MCP_AGENT_MAX_TTL_SECONDS = 86_400; // 24 hours

export function createSessionToken(
  ownerAddress: string,
  options?: { scope?: SessionScope; ttlSeconds?: number },
): string {
  const normalized = normalizeSessionOwner(ownerAddress);
  if (!normalized) {
    throw new Error("INVALID_SESSION_OWNER");
  }
  const scope: SessionScope = options?.scope ?? "operator";
  if (scope !== "operator" && scope !== "mcp-agent") {
    throw new Error("INVALID_SESSION_SCOPE");
  }
  const maxTtlSeconds =
    scope === "mcp-agent" ? MCP_AGENT_MAX_TTL_SECONDS : SESSION_TTL_SECONDS;
  let ttlSeconds = maxTtlSeconds;
  if (options?.ttlSeconds !== undefined) {
    if (
      typeof options.ttlSeconds !== "number" ||
      !Number.isFinite(options.ttlSeconds) ||
      options.ttlSeconds <= 0
    ) {
      throw new Error("INVALID_SESSION_TTL");
    }
    ttlSeconds = Math.min(maxTtlSeconds, Math.max(1, Math.floor(options.ttlSeconds)));
  }
  const now = Date.now();
  const payload = {
    ownerAddress: normalized,
    scope,
    iat: now,
    exp: now + ttlSeconds * 1000,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  return `${payloadB64}.${signPayload(payloadB64, "session")}`;
}

export function verifySessionTokenClaims(
  token: string | undefined | null,
  nowMs = Date.now(),
): SessionTokenClaims | null {
  const payload = verifySignedToken<{
    ownerAddress?: string;
    scope?: unknown;
    exp?: number;
  }>(token, "session");
  if (
    !payload ||
    typeof payload.ownerAddress !== "string" ||
    typeof payload.exp !== "number" ||
    !Number.isFinite(payload.exp) ||
    nowMs > payload.exp
  ) {
    return null;
  }
  const normalized = normalizeSessionOwner(payload.ownerAddress);
  if (!normalized) return null;

  let scope: SessionScope = "operator";
  if (payload.scope !== undefined) {
    if (payload.scope !== "operator" && payload.scope !== "mcp-agent") {
      return null;
    }
    scope = payload.scope;
  }

  return {
    ownerAddress: normalized,
    scope,
    exp: payload.exp,
  };
}

export function verifySessionToken(
  token: string | undefined | null,
): string | null {
  return verifySessionTokenClaims(token)?.ownerAddress ?? null;
}

export async function getAuthenticatedSessionClaims(): Promise<SessionTokenClaims | null> {
  try {
    const store = await cookies();
    const token = store.get(SESSION_COOKIE_NAME)?.value;
    return verifySessionTokenClaims(token);
  } catch {
    return null;
  }
}

export async function getAuthenticatedOwnerAddress(): Promise<string | null> {
  const claims = await getAuthenticatedSessionClaims();
  return claims?.ownerAddress ?? null;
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
