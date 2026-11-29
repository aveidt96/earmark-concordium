"use client";

export interface ConcordiumBalanceSnapshot {
  ok: boolean;
  concordiumAgentId: string;
  agentAddress: string;
  agentBalanceMicroCcd: string | null;
  userAddress: string | null;
  userBalanceMicroCcd: string | null;
  mandate: {
    consumedMinor: string;
    capMinor: string;
  };
}

export function formatCcdFromMicro(microCcd: string | null | undefined): string {
  if (!microCcd || !/^\d+$/.test(microCcd)) return "— CCD";
  const value = BigInt(microCcd);
  const whole = value / 1_000_000n;
  const frac = (value % 1_000_000n).toString().padStart(6, "0").slice(0, 4);
  return `${whole.toString()}.${frac} CCD`;
}

export async function fetchConcordiumBalance(
  userAddress?: string | null,
): Promise<ConcordiumBalanceSnapshot | null> {
  try {
    const query = userAddress
      ? `?address=${encodeURIComponent(userAddress)}`
      : "";
    const res = await fetch(`/api/concordium/balance${query}`, {
      cache: "no-store",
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

export async function topUpEarmark(
  fromAccount: string,
  agentAddress: string,
  microCcdAmount = 10_000n,
): Promise<string> {
  if (typeof window === "undefined") {
    throw new Error("BROWSER_WALLET_CLIENT_ONLY");
  }
  const [{ detectConcordiumProvider }, { AccountAddress, AccountTransactionType, CcdAmount }] =
    await Promise.all([
      import("@concordium/browser-wallet-api-helpers"),
      import("@concordium/web-sdk"),
    ]);
  const provider = await detectConcordiumProvider(2000);
  return provider.sendTransaction(fromAccount, AccountTransactionType.Transfer, {
    amount: CcdAmount.fromMicroCcd(microCcdAmount),
    toAddress: AccountAddress.fromBase58(agentAddress),
  });
}
