"use client";

export interface ConcordiumBalanceSnapshot {
  ok: boolean;
  authenticated?: boolean;
  isJudgeSandbox?: boolean;
  walletType?: "evm" | "concordium" | "judge" | null;
  ownerAddress?: string | null;
  concordiumAgentId: string;
  agentAddress: string;
  agentBalanceMicroCcd: string | null;
  sponsorAddress?: string;
  sponsorBalanceMicroCcd?: string;
  sponsorLowGas?: boolean;
  userAddress: string | null;
  userBalanceMicroCcd: string | null;
  availableAllowanceMicroCcd?: string;
  mandate: {
    id?: string;
    consumedMinor: string;
    capMinor: string;
    perTransactionMinor?: string;
    expiresAt?: string;
  };
}

export function formatCcdFromMicro(microCcd: string | null | undefined): string {
  if (!microCcd || !/^\d+$/.test(microCcd)) return "— CCD";
  const value = BigInt(microCcd);
  const whole = value / 1_000_000n;
  const frac = (value % 1_000_000n).toString().padStart(6, "0").slice(0, 4);
  return `${whole.toString()}.${frac} CCD`;
}

export async function fetchConcordiumBalance(): Promise<ConcordiumBalanceSnapshot | null> {
  try {
    const res = await fetch("/api/concordium/balance", {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!res.ok) return null;
    return (await res.json()) as ConcordiumBalanceSnapshot;
  } catch {
    return null;
  }
}

export async function detectConnectedConcordiumAccount(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  try {
    const { detectConcordiumProvider } = await import(
      "@concordium/browser-wallet-api-helpers"
    );
    const provider = await detectConcordiumProvider(1500);
    const account = await provider.getMostRecentlySelectedAccount();
    return account ?? null;
  } catch {
    return null;
  }
}

export async function connectConcordiumWallet(): Promise<{
  installed: boolean;
  account: string | null;
}> {
  if (typeof window === "undefined") {
    return { installed: false, account: null };
  }
  try {
    const { detectConcordiumProvider } = await import(
      "@concordium/browser-wallet-api-helpers"
    );
    const provider = await detectConcordiumProvider(2000);
    const account = await provider.connect();
    return { installed: true, account: account ?? null };
  } catch {
    return { installed: false, account: null };
  }
}

export async function authenticateConcordiumWallet(): Promise<{
  installed: boolean;
  account: string | null;
  authenticated: boolean;
  error?: string;
}> {
  if (typeof window === "undefined") {
    return { installed: false, account: null, authenticated: false };
  }
  let provider: Awaited<
    ReturnType<
      typeof import("@concordium/browser-wallet-api-helpers").detectConcordiumProvider
    >
  >;
  try {
    const { detectConcordiumProvider } = await import(
      "@concordium/browser-wallet-api-helpers"
    );
    provider = await detectConcordiumProvider(2000);
  } catch {
    return { installed: false, account: null, authenticated: false };
  }

  let account: string | undefined;
  try {
    account = await provider.connect();
  } catch {
    return {
      installed: true,
      account: null,
      authenticated: false,
      error: "Wallet connection declined.",
    };
  }
  if (!account) {
    return {
      installed: true,
      account: null,
      authenticated: false,
      error: "Wallet connection declined.",
    };
  }

  const challengeRes = await fetch("/api/auth/challenge", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: account }),
  });
  const challengeBody = (await challengeRes.json().catch(() => ({}))) as {
    ok?: boolean;
    challengeToken?: string;
    message?: string;
    error?: string;
  };
  if (
    !challengeRes.ok ||
    !challengeBody.challengeToken ||
    !challengeBody.message
  ) {
    return {
      installed: true,
      account,
      authenticated: false,
      error: challengeBody.error || "Failed to create sign-in challenge.",
    };
  }

  let signature: unknown;
  try {
    signature = await provider.signMessage(account, challengeBody.message);
  } catch {
    return {
      installed: true,
      account,
      authenticated: false,
      error: "Message signature declined.",
    };
  }

  const verifyRes = await fetch("/api/auth/verify", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      address: account,
      challengeToken: challengeBody.challengeToken,
      signature,
    }),
  });
  const verifyBody = (await verifyRes.json().catch(() => ({}))) as {
    ok?: boolean;
    ownerAddress?: string;
    error?: string;
  };
  if (!verifyRes.ok || !verifyBody.ok || !verifyBody.ownerAddress) {
    return {
      installed: true,
      account,
      authenticated: false,
      error: verifyBody.error || "Wallet signature verification failed.",
    };
  }

  return {
    installed: true,
    account: verifyBody.ownerAddress,
    authenticated: true,
  };
}

export async function logoutConcordiumSession(): Promise<void> {
  try {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
  } catch {
    // Ignore network errors during logout.
  }
}

export async function topUpEarmark(
  fromAccount: string,
  agentAddress: string,
  microCcdAmount = 10_000n,
): Promise<string> {
  if (typeof window === "undefined") {
    throw new Error("BROWSER_WALLET_CLIENT_ONLY");
  }
  const [
    { detectConcordiumProvider },
    { AccountAddress, AccountTransactionType, CcdAmount },
  ] = await Promise.all([
    import("@concordium/browser-wallet-api-helpers"),
    import("@concordium/web-sdk"),
  ]);
  const provider = await detectConcordiumProvider(2000);
  return provider.sendTransaction(fromAccount, AccountTransactionType.Transfer, {
    amount: CcdAmount.fromMicroCcd(microCcdAmount),
    toAddress: AccountAddress.fromBase58(agentAddress),
  });
}
