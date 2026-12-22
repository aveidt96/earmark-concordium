"use client";

interface Eip1193Provider {
  request(args: {
    method: string;
    params?: unknown[] | object;
  }): Promise<unknown>;
  providers?: Eip1193Provider[];
  isMetaMask?: boolean;
  isRabby?: boolean;
  isCoinbaseWallet?: boolean;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export function isEvmWalletAddress(value?: string | null): boolean {
  if (!value || typeof value !== "string") return false;
  return /^0x[0-9a-fA-F]{40}$/.test(value.trim());
}

export function shortEvmAddress(address: string): string {
  const trimmed = address.trim();
  if (trimmed.length <= 12) return trimmed;
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
}

function getInjectedEvmProvider(): Eip1193Provider | null {
  if (typeof window === "undefined" || !window.ethereum) return null;
  const eth = window.ethereum;
  if (Array.isArray(eth.providers) && eth.providers.length > 0) {
    const preferred =
      eth.providers.find((p) => p.isRabby || p.isMetaMask || p.isCoinbaseWallet) ??
      eth.providers[0];
    return preferred ?? eth;
  }
  return eth;
}

function isUserRejection(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 4001 || code === "ACTION_REJECTED") return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /rejected|denied|cancel/i.test(message);
}

export async function authenticateEvmWallet(): Promise<{
  installed: boolean;
  account: string | null;
  authenticated: boolean;
  error?: string;
}> {
  const provider = getInjectedEvmProvider();
  if (!provider) {
    return {
      installed: false,
      account: null,
      authenticated: false,
      error:
        "No EVM wallet detected. Install MetaMask, Rabby, or Base Wallet to sign in with Ethereum.",
    };
  }

  let account: string | null = null;
  try {
    const raw = await provider.request({ method: "eth_requestAccounts" });
    if (Array.isArray(raw) && typeof raw[0] === "string" && isEvmWalletAddress(raw[0])) {
      account = raw[0];
    }
  } catch (error) {
    return {
      installed: true,
      account: null,
      authenticated: false,
      error: isUserRejection(error)
        ? "Wallet connection declined."
        : "Unable to connect to your EVM wallet.",
    };
  }

  if (!account) {
    return {
      installed: true,
      account: null,
      authenticated: false,
      error: "No EVM account selected in wallet.",
    };
  }

  let chainId = 84532;
  try {
    const rawChain = await provider.request({ method: "eth_chainId" });
    if (typeof rawChain === "string" && /^0x[0-9a-fA-F]+$/.test(rawChain)) {
      const parsed = Number(BigInt(rawChain));
      if (Number.isInteger(parsed) && parsed > 0) {
        chainId = parsed;
      }
    }
  } catch {
    // Fall back to Base Sepolia (84532) if eth_chainId is unavailable.
  }

  let challengeBody: {
    ok?: boolean;
    message?: string;
    challengeToken?: string;
    error?: string;
  } = {};
  try {
    const challengeRes = await fetch("/api/auth/evm/challenge", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: account, chainId }),
    });
    challengeBody = (await challengeRes.json().catch(() => ({}))) as typeof challengeBody;
    if (!challengeRes.ok || !challengeBody.message || !challengeBody.challengeToken) {
      return {
        installed: true,
        account,
        authenticated: false,
        error: challengeBody.error || "Failed to create SIWE sign-in challenge.",
      };
    }
  } catch {
    return {
      installed: true,
      account,
      authenticated: false,
      error: "Network error while requesting SIWE challenge.",
    };
  }

  let signature: string;
  try {
    const rawSig = await provider.request({
      method: "personal_sign",
      params: [challengeBody.message, account],
    });
    if (typeof rawSig !== "string" || !rawSig.startsWith("0x")) {
      return {
        installed: true,
        account,
        authenticated: false,
        error: "Wallet returned an invalid signature.",
      };
    }
    signature = rawSig;
  } catch (error) {
    return {
      installed: true,
      account,
      authenticated: false,
      error: isUserRejection(error)
        ? "SIWE signature request declined."
        : "Unable to sign the SIWE message in your EVM wallet.",
    };
  }

  try {
    const verifyRes = await fetch("/api/auth/evm/verify", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: challengeBody.message,
        signature,
        challengeToken: challengeBody.challengeToken,
      }),
    });
    const verifyBody = (await verifyRes.json().catch(() => ({}))) as {
      ok?: boolean;
      authenticated?: boolean;
      ownerAddress?: string;
      error?: string;
    };
    if (!verifyRes.ok || !verifyBody.authenticated || !verifyBody.ownerAddress) {
      return {
        installed: true,
        account,
        authenticated: false,
        error: verifyBody.error || "EVM signature verification failed.",
      };
    }
    return {
      installed: true,
      account: verifyBody.ownerAddress,
      authenticated: true,
    };
  } catch {
    return {
      installed: true,
      account,
      authenticated: false,
      error: "Network error while verifying SIWE signature.",
    };
  }
}
