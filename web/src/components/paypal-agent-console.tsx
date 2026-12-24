"use client";
import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { PurchasingChat } from "./purchasing-chat";
import { Badge, Button, Icon } from "./glass";
import {
  ConcordiumAgentBadge,
  ConcordiumReceiptSummary,
  ConcordiumSettleControl,
  fetchConcordiumAudit,
  shortConcordium,
  type ConcordiumAuditSnapshot,
} from "./concordium-settle";
import { V2OperatorControlCenter } from "./v2-operator-panels";
import {
  authenticateConcordiumWallet,
  fetchConcordiumBalance,
  formatCcdFromMicro,
  logoutConcordiumSession,
  topUpEarmark,
  type ConcordiumBalanceSnapshot,
} from "../lib/concordium-wallet";
import {
  authenticateEvmWallet,
  isEvmWalletAddress,
  shortEvmAddress,
} from "../lib/evm-wallet";
import {
  PAYPAL_CORE_DEMO_SCENARIOS,
  PAYPAL_EXTRA_POLICY_SCENARIOS,
  PUBLIC_DEMO_ONLY,
  VERIFIED_PAYPAL_AGENT_RECEIPT,
  type PayPalAgentEvaluationResult,
  type PayPalAgentExecutionMode,
  type PayPalAgentScenarioId,
  type PurchasingChatResult,
} from "../lib/paypal-agent";

type EarmarkBalanceSnapshot = ConcordiumBalanceSnapshot & {
  availableAllowanceMicroCcd?: string;
};

function parseCcdToMicroCcd(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(trimmed)) return null;
  const [wholeStr = "0", fracStr = ""] = trimmed.split(".");
  const micro =
    BigInt(wholeStr) * 1_000_000n + BigInt(fracStr.padEnd(6, "0"));
  return micro > 0n ? micro : null;
}

function formatMicroCcdInput(microCcd: string): string {
  const value = BigInt(microCcd);
  const whole = value / 1_000_000n;
  const frac = (value % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

function formatMinorUsd(minor: string | undefined, currency = "USD") {
  if (!minor) return `$0.00 ${currency}`;
  const value = BigInt(minor);
  const whole = value / 100n;
  const cents = (value % 100n).toString().padStart(2, "0");
  return `$${whole.toString()}.${cents} ${currency}`;
}

function PurchasingConversation({
  result,
  loading,
  publicResearch = false,
  section = "firewall",
}: {
  result: PayPalAgentEvaluationResult | null;
  loading: boolean;
  publicResearch?: boolean;
  section?: "firewall" | "ai";
}) {
  const [chatOpen, setChatMode] = useState(false);
  const chatMode = publicResearch || chatOpen;
  const [chatResult, setChatResult] = useState<PurchasingChatResult | null>(
    null,
  );
  const [activeOfferMicroCcd, setActiveOfferMicroCcd] = useState<string | null>(
    null,
  );
  const [blockedPolicy, setBlockedPolicy] = useState<{
    code: string;
    amountMinor?: string;
  } | null>(null);
  const [audit, setAudit] = useState<ConcordiumAuditSnapshot | null>(null);
  const [balance, setBalance] = useState<EarmarkBalanceSnapshot | null>(null);
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [judgeSandboxSession, setJudgeSandboxSession] = useState(false);
  const [demoModeActive, setDemoModeActive] = useState(false);
  const [copiedProofCurl, setCopiedProofCurl] = useState(false);
  const [walletNote, setWalletNote] = useState("");
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [walletExtensionMissing, setWalletExtensionMissing] = useState(false);
  const [allotCcd, setAllotCcd] = useState("100");
  const [rotateOpen, setRotateOpen] = useState(false);
  const [rotateCapCcd, setRotateCapCcd] = useState("10");
  const [rotatePerTxCcd, setRotatePerTxCcd] = useState("");
  const [rotateExpiryDays, setRotateExpiryDays] = useState<"7" | "30" | "90">(
    "30",
  );
  const [rotateBusy, setRotateBusy] = useState(false);
  const [rotateStatus, setRotateStatus] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);
  const walletMenuRef = useRef<HTMLDivElement | null>(null);

  const refreshBalance = useCallback(() => {
    void fetchConcordiumBalance().then((snap) => {
      if (snap) {
        setBalance(snap);
        setWalletAddress(
          snap.authenticated && snap.ownerAddress ? snap.ownerAddress : null,
        );
        setJudgeSandboxSession(snap.isJudgeSandbox === true);
      }
    });
  }, []);

  const refreshAudit = useCallback(() => {
    setBlockedPolicy(null);
    void fetchConcordiumAudit().then((snapshot) => {
      if (snapshot) setAudit(snapshot);
    });
    refreshBalance();
  }, [refreshBalance]);

  useEffect(() => {
    refreshBalance();
  }, [refreshBalance]);

  useEffect(() => {
    void fetchConcordiumAudit().then((snapshot) => {
      if (snapshot) setAudit(snapshot);
    });
  }, []);

  useEffect(() => {
    if (!walletOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setWalletOpen(false);
    }
    function handleMouseDown(event: MouseEvent) {
      if (!walletMenuRef.current?.contains(event.target as Node)) {
        setWalletOpen(false);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [walletOpen]);

  const isEvmSession = isEvmWalletAddress(walletAddress);

  async function handleConnectWallet() {
    setWalletBusy(true);
    setWalletNote("");
    try {
      const res = await authenticateConcordiumWallet();
      if (!res.installed) {
        setWalletExtensionMissing(true);
        setWalletNote("");
        return;
      }
      if (!res.authenticated || !res.account) {
        setWalletExtensionMissing(false);
        setWalletNote(res.error || "Wallet sign-in declined.");
        return;
      }
      setWalletExtensionMissing(false);
      setWalletAddress(res.account);
      setJudgeSandboxSession(false);
      refreshBalance();
      refreshAudit();
    } finally {
      setWalletBusy(false);
    }
  }

  async function handleConnectEvmWallet() {
    setWalletBusy(true);
    setWalletNote("");
    setWalletExtensionMissing(false);
    try {
      const res = await authenticateEvmWallet();
      if (!res.authenticated || !res.account) {
        setWalletNote(res.error || "EVM wallet sign-in declined.");
        return;
      }
      setWalletAddress(res.account);
      setJudgeSandboxSession(false);
      setWalletOpen(false);
      refreshBalance();
      refreshAudit();
    } finally {
      setWalletBusy(false);
    }
  }

  async function handleDisconnectWallet() {
    setWalletBusy(true);
    try {
      await logoutConcordiumSession();
      setWalletAddress(null);
      setJudgeSandboxSession(false);
      setWalletNote("");
      setWalletExtensionMissing(false);
      setWalletOpen(false);
      refreshBalance();
    } finally {
      setWalletBusy(false);
    }
  }

  async function handleFundEarmark() {
    if (judgeSandboxSession || isEvmSession || !walletAddress || !balance?.agentAddress) return;
    const addMicro = parseCcdToMicroCcd(allotCcd);
    if (!addMicro) {
      setWalletNote("Enter a positive CCD amount (up to 6 decimals).");
      return;
    }
    const label = allotCcd.trim();
    setWalletBusy(true);
    try {
      let txHash: string | undefined;
      if (walletAddress !== balance.agentAddress) {
        setWalletNote(`Transferring ${label} CCD to Earmark…`);
        txHash = await topUpEarmark(
          walletAddress,
          balance.agentAddress,
          addMicro,
        );
        setWalletNote(`Waiting for on-chain finalization…`);
      } else {
        setWalletNote(`Allocating ${label} CCD to Earmark Balance…`);
      }

      const res = await fetch("/api/concordium/balance", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          addMicroCcd: addMicro.toString(),
          ...(txHash ? { txHash } : {}),
        }),
      });
      if (!res.ok) {
        let errMsg = "Failed to credit Earmark Balance.";
        try {
          const errBody = (await res.json()) as { error?: unknown };
          if (typeof errBody.error === "string" && errBody.error.trim()) {
            errMsg = errBody.error.trim();
          }
        } catch {
          // Keep fallback error message if response is not JSON.
        }
        setWalletNote(errMsg);
        return;
      }
      const updated = (await res.json()) as {
        consumedMinor?: string;
        capMinor?: string;
        availableAllowanceMicroCcd?: string;
      };
      if (
        updated.availableAllowanceMicroCcd &&
        updated.capMinor &&
        updated.consumedMinor
      ) {
        const nextAllowance = updated.availableAllowanceMicroCcd;
        const nextCap = updated.capMinor;
        const nextConsumed = updated.consumedMinor;
        setBalance((prev) =>
          prev
            ? {
                ...prev,
                availableAllowanceMicroCcd: nextAllowance,
                mandate: {
                  consumedMinor: nextConsumed,
                  capMinor: nextCap,
                },
              }
            : prev,
        );
      }
      setWalletNote(
        txHash
          ? `Funded +${label} CCD (${shortConcordium(txHash)}).`
          : `Allotted +${label} CCD to Earmark Balance.`,
      );
      refreshAudit();
    } catch {
      setWalletNote("Funding cancelled or failed.");
    } finally {
      setWalletBusy(false);
    }
  }

  async function handleDefundEarmark() {
    if (judgeSandboxSession || isEvmSession || !walletAddress) return;
    const amountMicro = parseCcdToMicroCcd(allotCcd);
    if (!amountMicro) {
      setWalletNote("Enter a positive CCD amount (up to 6 decimals).");
      return;
    }
    const label = allotCcd.trim();
    setWalletBusy(true);
    setWalletNote(`Withdrawing ${label} CCD from Earmark…`);
    try {
      const res = await fetch("/api/concordium/balance", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "defund",
          amountMicroCcd: amountMicro.toString(),
        }),
      });
      if (!res.ok) {
        let errMsg = "Failed to defund Earmark Balance.";
        try {
          const errBody = (await res.json()) as { error?: unknown };
          if (typeof errBody.error === "string" && errBody.error.trim()) {
            errMsg = errBody.error.trim();
          }
        } catch {
          // Keep fallback error message if response is not JSON.
        }
        setWalletNote(errMsg);
        return;
      }
      const updated = (await res.json()) as {
        consumedMinor?: string;
        capMinor?: string;
        availableAllowanceMicroCcd?: string;
        txHash?: string;
      };
      if (
        updated.availableAllowanceMicroCcd !== undefined &&
        updated.capMinor !== undefined &&
        updated.consumedMinor !== undefined
      ) {
        const nextAllowance = updated.availableAllowanceMicroCcd;
        const nextCap = updated.capMinor;
        const nextConsumed = updated.consumedMinor;
        setBalance((prev) =>
          prev
            ? {
                ...prev,
                availableAllowanceMicroCcd: nextAllowance,
                mandate: {
                  consumedMinor: nextConsumed,
                  capMinor: nextCap,
                },
              }
            : prev,
        );
      }
      setWalletNote(
        updated.txHash
          ? `Defunded -${label} CCD (${shortConcordium(updated.txHash)}).`
          : `Defunded -${label} CCD from Earmark Balance.`,
      );
      refreshAudit();
    } catch {
      setWalletNote("Defund cancelled or failed.");
    } finally {
      setWalletBusy(false);
    }
  }

  function openRotateModal() {
    if (judgeSandboxSession || !walletAddress) return;
    if (balance?.mandate.capMinor && /^\d+$/.test(balance.mandate.capMinor)) {
      const capBig = BigInt(balance.mandate.capMinor);
      if (capBig > 0n) {
        setRotateCapCcd(formatMicroCcdInput(balance.mandate.capMinor));
      }
    }
    if (
      balance?.mandate.perTransactionMinor &&
      /^\d+$/.test(balance.mandate.perTransactionMinor)
    ) {
      setRotatePerTxCcd(
        formatMicroCcdInput(balance.mandate.perTransactionMinor),
      );
    } else {
      setRotatePerTxCcd("");
    }
    setRotateStatus(null);
    setRotateOpen(true);
  }

  async function handleRotateMandate() {
    if (judgeSandboxSession || !walletAddress || rotateBusy) return;
    const capMicro = parseCcdToMicroCcd(rotateCapCcd);
    if (!capMicro) {
      setRotateStatus({
        tone: "error",
        text: "Enter a positive mandate cap in CCD (up to 6 decimals).",
      });
      return;
    }
    let perTxMicro: bigint | undefined;
    if (rotatePerTxCcd.trim()) {
      const parsedPerTx = parseCcdToMicroCcd(rotatePerTxCcd);
      if (!parsedPerTx) {
        setRotateStatus({
          tone: "error",
          text: "Per-transaction cap must be a positive CCD amount.",
        });
        return;
      }
      if (parsedPerTx > capMicro) {
        setRotateStatus({
          tone: "error",
          text: "Per-transaction cap cannot exceed the total mandate cap.",
        });
        return;
      }
      perTxMicro = parsedPerTx;
    }

    const days = Number(rotateExpiryDays);
    const expiresAt = new Date(
      Date.now() + days * 24 * 60 * 60 * 1000,
    ).toISOString();

    setRotateBusy(true);
    setRotateStatus(null);
    try {
      const res = await fetch("/api/concordium/mandates/rotate", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          capMinor: capMicro.toString(),
          ...(perTxMicro ? { perTransactionMinor: perTxMicro.toString() } : {}),
          expiresAt,
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        previousMandateId?: string | null;
        newMandateId?: string;
        availableAllowanceMicroCcd?: string;
        mandate?: {
          id: string;
          capMinor: string;
          consumedMinor: string;
          perTransactionMinor: string;
          expiresAt: string;
        };
      } | null;

      if (!res.ok || !body?.ok) {
        setRotateStatus({
          tone: "error",
          text: body?.error || "Failed to rotate spending mandate.",
        });
        return;
      }

      if (body.mandate) {
        const nextMandate = body.mandate;
        const nextAllowance =
          body.availableAllowanceMicroCcd ?? nextMandate.capMinor;
        setBalance((prev) =>
          prev
            ? {
                ...prev,
                availableAllowanceMicroCcd: nextAllowance,
                mandate: {
                  id: nextMandate.id,
                  capMinor: nextMandate.capMinor,
                  consumedMinor: nextMandate.consumedMinor,
                  perTransactionMinor: nextMandate.perTransactionMinor,
                  expiresAt: nextMandate.expiresAt,
                },
              }
            : prev,
        );
      }

      const nextShort = body.newMandateId
        ? body.newMandateId.slice(0, 8)
        : "new";
      const prevShort = body.previousMandateId
        ? `${body.previousMandateId.slice(0, 8)} → `
        : "";
      setRotateStatus({
        tone: "ok",
        text: `Rotated mandate (${prevShort}${nextShort}) to ${rotateCapCcd.trim()} CCD.`,
      });
      refreshAudit();
    } catch {
      setRotateStatus({
        tone: "error",
        text: "Network error while rotating mandate.",
      });
    } finally {
      setRotateBusy(false);
    }
  }

  const agentIdDisplay =
    balance?.concordiumAgentId || audit?.concordiumAgentId || "";
  const availableAllowanceMicroCcd = balance
    ? (balance.availableAllowanceMicroCcd ??
      (() => {
        const diff =
          BigInt(balance.mandate.capMinor) -
          BigInt(balance.mandate.consumedMinor);
        return (diff > 0n ? diff : 0n).toString();
      })())
    : null;
  const canDefund =
    availableAllowanceMicroCcd !== null &&
    BigInt(availableAllowanceMicroCcd) > 0n;

  const current = chatMode ? chatResult : loading ? null : result;
  const allowed = current?.authorizationDecision.allowed === true;
  const judgeSandbox = PUBLIC_DEMO_ONLY && chatMode && !publicResearch;
  const isFirewallView = Boolean(publicResearch && section === "firewall");
  return (
    <div
      className="norway-commerce"
      data-testid="norway-purchasing-conversation"
      style={
        isFirewallView
          ? {
              gridTemplateColumns: "minmax(0, 1fr)",
              maxWidth: "1100px",
              width: "100%",
              marginInline: "auto",
              gap: "28px",
            }
          : undefined
      }
    >
      <aside className="norway-overview">
        {publicResearch && judgeSandboxSession && (
          <div
            role="status"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "8px 12px",
              background: "#f3f4f1",
              border: "1px solid #e4e6e0",
              borderRadius: "14px",
              padding: "10px 14px",
              marginBottom: "14px",
              fontSize: "13px",
              color: "#11161c",
            }}
          >
            <span>
              <strong>Judge Sandbox Mode</strong> · Pre-funded with 50% of
              Testnet pool (Fund/Defund disabled)
            </span>
            <button
              type="button"
              disabled={walletBusy}
              onClick={() => void handleDisconnectWallet()}
              style={{
                background: "#fff",
                border: "1px solid #d5d8d0",
                borderRadius: "10px",
                padding: "5px 11px",
                fontSize: "12.5px",
                fontWeight: 500,
                color: "#11161c",
                cursor: walletBusy ? "not-allowed" : "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Exit Sandbox
            </button>
          </div>
        )}
        <header className="norway-page-heading">
          <div style={{ flex: "1 1 auto", minWidth: 0 }}>
            <h1>
              {publicResearch
                ? section === "ai"
                  ? "Earmark AI"
                  : "Your agent can't overspend, even if the model is tricked."
                : "Policy Firewall"}
            </h1>
            <p>
              {publicResearch
                ? section === "ai"
                  ? "Gemini research, Concordium x402 tool chains, and policy-gated agent checkout."
                  : "Set budgets, allowlists and human approval, enforced outside the AI."
                : PUBLIC_DEMO_ONLY
                  ? "Try a controlled purchase with synthetic offers and real policy checks."
                  : "Compare synthetic offers under policy or evaluate real multi-rail guardrails."}
            </p>
            {publicResearch && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "10px 12px",
                  marginTop: "14px",
                }}
              >
                {section === "firewall" ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        if (typeof window !== "undefined") {
                          window.dispatchEvent(
                            new CustomEvent("earmark:start-demo"),
                          );
                        }
                      }}
                      style={{
                        background: "#0d131a",
                        color: "#fff",
                        border: "1px solid #0d131a",
                        borderRadius: "12px",
                        padding: "10px 18px",
                        fontSize: "14px",
                        fontWeight: 600,
                        cursor: "pointer",
                        whiteSpace: "nowrap",
                      }}
                    >
                      Try Interactive Demo
                    </button>
                    <button
                      type="button"
                      onClick={() => setWalletOpen((open) => !open)}
                      style={{
                        background: "#fff",
                        color: "#11161c",
                        border: "1px solid #d5d8d0",
                        borderRadius: "12px",
                        padding: "10px 16px",
                        fontSize: "14px",
                        fontWeight: 500,
                        cursor: "pointer",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {walletAddress ? "Manage Wallet" : "Connect Wallet"}
                    </button>
                    <div
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "12px",
                        marginLeft: "4px",
                        fontSize: "12.5px",
                      }}
                    >
                      <a
                        href="#technical-details"
                        style={{
                          color: "#5b6470",
                          textDecoration: "underline",
                          textUnderlineOffset: "3px",
                        }}
                      >
                        Technical details
                      </a>
                      <a
                        href="#judge-panel"
                        onClick={() => {
                          if (typeof window !== "undefined") {
                            window.dispatchEvent(
                              new CustomEvent("earmark:open-judge-panel"),
                            );
                          }
                        }}
                        style={{
                          color: "#5b6470",
                          textDecoration: "underline",
                          textUnderlineOffset: "3px",
                        }}
                      >
                        Judge Panel
                      </a>
                    </div>
                  </>
                ) : (
                  <Link
                    href="/"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      fontSize: "11.5px",
                      fontWeight: 500,
                      color: "#11161c",
                      background: "#fff",
                      border: "1px solid #d5d8d0",
                      borderRadius: "999px",
                      padding: "3px 10px",
                      textDecoration: "none",
                    }}
                  >
                    <span>← Spend Control Firewall</span>
                  </Link>
                )}
              </div>
            )}
          </div>
          <div
            ref={walletMenuRef}
            className="concordium-header-actions"
            style={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "10px",
              maxWidth: "100%",
              minWidth: 0,
              position: "relative",
            }}
          >
            {!isFirewallView && (
              <ConcordiumAgentBadge
                concordiumAgentId={agentIdDisplay}
                agentAddress={balance?.agentAddress}
                rails={audit?.rails}
                className="concordium-cis-badge max-w-full flex-wrap break-all"
              />
            )}
            <button
              type="button"
              className="concordium-wallet-trigger"
              aria-expanded={walletOpen}
              aria-haspopup="dialog"
              onClick={() => setWalletOpen((open) => !open)}
              style={{
                background: "#fff",
                border: "1px solid #e4e6e0",
                borderRadius: "999px",
                padding: "8px 14px",
                fontSize: "13.5px",
                fontWeight: 500,
                color: "#0d131a",
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <Icon name="wallet" />
              {judgeSandboxSession ? (
                <>
                  <span
                    aria-hidden="true"
                    style={{
                      width: "8px",
                      height: "8px",
                      borderRadius: "999px",
                      background: "#0e8f6a",
                      display: "inline-block",
                    }}
                  />
                  <span>Judge Sandbox</span>
                </>
              ) : walletAddress ? (
                <>
                  <span
                    aria-hidden="true"
                    style={{
                      width: "8px",
                      height: "8px",
                      borderRadius: "999px",
                      background: "#0e8f6a",
                      display: "inline-block",
                    }}
                  />
                  {isEvmSession ? (
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "10.5px",
                        fontWeight: 600,
                        background: "#eef4ff",
                        color: "#1d4ed8",
                        border: "1px solid #bfdbfe",
                        borderRadius: "999px",
                        padding: "1px 6px",
                        lineHeight: 1.4,
                      }}
                    >
                      EVM
                    </span>
                  ) : (
                    <span>
                      {formatCcdFromMicro(balance?.userBalanceMicroCcd)}
                    </span>
                  )}
                  <span
                    style={{
                      color: "#5b6470",
                      fontFamily: "var(--font-mono)",
                      fontSize: "12px",
                    }}
                  >
                    {isEvmSession
                      ? shortEvmAddress(walletAddress)
                      : shortConcordium(walletAddress, 6, 4)}
                  </span>
                </>
              ) : (
                <span>Connect Wallet</span>
              )}
            </button>
            {walletOpen && (
              <div
                role="dialog"
                aria-label="Wallet Connection"
                className="concordium-wallet-popover"
                style={{
                  position: "absolute",
                  top: "calc(100% + 10px)",
                  right: 0,
                  zIndex: 40,
                  width: "340px",
                  maxWidth: "calc(100vw - 32px)",
                  background: "#fff",
                  border: "1px solid #e4e6e0",
                  borderRadius: "18px",
                  padding: "18px",
                  boxShadow: "0 16px 40px rgba(17, 22, 28, 0.12)",
                  color: "#11161c",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                  }}
                >
                  <strong style={{ fontSize: "15px", fontWeight: 600 }}>
                    {isEvmSession
                      ? "EVM Wallet (SIWE)"
                      : walletAddress
                        ? "Concordium Wallet"
                        : "Connect Wallet"}
                  </strong>
                  <button
                    type="button"
                    aria-label="Close wallet menu"
                    onClick={() => setWalletOpen(false)}
                    style={{
                      background: "#f3f4f1",
                      border: "1px solid #e4e6e0",
                      borderRadius: "999px",
                      width: "28px",
                      height: "28px",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      color: "#5b6470",
                      fontSize: "16px",
                      lineHeight: 1,
                      cursor: "pointer",
                    }}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </div>
                <div
                  style={{
                    background: "#f3f4f1",
                    border: "1px solid #e4e6e0",
                    borderRadius: "12px",
                    padding: "10px 12px",
                    fontSize: "12px",
                    lineHeight: 1.45,
                    color: "#5b6470",
                    margin: "12px 0 14px",
                  }}
                >
                  {isEvmSession
                    ? "Base Sepolia (eip155:84532) · Signed in via EIP-4361 (SIWE). EVM sessions operate on Base Sepolia USDC mandates."
                    : "Multi-rail testnet environment · Sign in with an EVM wallet (MetaMask / Rabby / Base) for USDC mandates or Concordium Wallet for CCD."}
                </div>
                {walletAddress ? (
                  <div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        fontSize: "11px",
                        fontFamily: "var(--font-mono)",
                        letterSpacing: "0.06em",
                        color: "#5b6470",
                        textTransform: "uppercase",
                        marginBottom: "4px",
                      }}
                    >
                      <span>Connected Account</span>
                      {isEvmSession && (
                        <span
                          style={{
                            fontSize: "10px",
                            fontWeight: 600,
                            background: "#eef4ff",
                            color: "#1d4ed8",
                            border: "1px solid #bfdbfe",
                            borderRadius: "999px",
                            padding: "0 6px",
                            letterSpacing: "0.02em",
                          }}
                        >
                          EVM
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "12px",
                        wordBreak: "break-all",
                        color: "#11161c",
                        marginBottom: "12px",
                      }}
                    >
                      {walletAddress}
                    </div>
                    {isEvmSession ? (
                      <div
                        style={{
                          padding: "10px 12px",
                          borderRadius: "12px",
                          border: "1px solid #e4e6e0",
                          background: "#f9f9f7",
                          fontSize: "12.5px",
                          lineHeight: 1.45,
                          color: "#5b6470",
                          marginBottom: "10px",
                        }}
                      >
                        EVM sessions operate on Base Sepolia USDC mandates in
                        the Firewall Control Center below. Concordium CCD
                        Fund/Defund requires a Concordium Wallet.
                      </div>
                    ) : (
                      <>
                        <div
                          style={{
                            display: "grid",
                            gap: "8px",
                            padding: "10px 12px",
                            borderRadius: "12px",
                            border: "1px solid #e4e6e0",
                            background: "#f9f9f7",
                            marginBottom: "14px",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: "8px",
                              fontSize: "13px",
                            }}
                          >
                            <span style={{ color: "#5b6470" }}>
                              Main Wallet Balance
                            </span>
                            <strong style={{ fontFamily: "var(--font-mono)" }}>
                              {formatCcdFromMicro(balance?.userBalanceMicroCcd)}
                            </strong>
                          </div>
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: "8px",
                              fontSize: "13px",
                            }}
                          >
                            <span style={{ color: "#5b6470" }}>
                              Earmark Balance
                            </span>
                            <strong style={{ fontFamily: "var(--font-mono)" }}>
                              {formatCcdFromMicro(availableAllowanceMicroCcd)}
                            </strong>
                          </div>
                        </div>
                        <div
                          style={{
                            display: "grid",
                            gap: "8px",
                            marginBottom: "10px",
                          }}
                        >
                          <div
                            className="concordium-allot-row"
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "6px",
                            }}
                          >
                            {(["10", "100"] as const).map((preset) => {
                              const active = allotCcd.trim() === preset;
                              return (
                                <button
                                  key={preset}
                                  type="button"
                                  onClick={() => setAllotCcd(preset)}
                                  style={{
                                    flex: "0 0 auto",
                                    background: active ? "#0d131a" : "#f3f4f1",
                                    color: active ? "#fff" : "#11161c",
                                    border: active
                                      ? "1px solid #0d131a"
                                      : "1px solid #e4e6e0",
                                    borderRadius: "10px",
                                    padding: "6px 10px",
                                    fontSize: "12.5px",
                                    fontWeight: 500,
                                    cursor: "pointer",
                                  }}
                                >
                                  {preset} CCD
                                </button>
                              );
                            })}
                            <button
                              type="button"
                              disabled={!canDefund}
                              onClick={() => {
                                if (availableAllowanceMicroCcd) {
                                  setAllotCcd(
                                    formatMicroCcdInput(
                                      availableAllowanceMicroCcd,
                                    ),
                                  );
                                }
                              }}
                              style={{
                                flex: "0 0 auto",
                                background: "#f3f4f1",
                                color: "#11161c",
                                border: "1px solid #e4e6e0",
                                borderRadius: "10px",
                                padding: "6px 9px",
                                fontSize: "12.5px",
                                fontWeight: 500,
                                cursor: canDefund ? "pointer" : "not-allowed",
                                opacity: canDefund ? 1 : 0.5,
                              }}
                            >
                              Max
                            </button>
                            <input
                              type="text"
                              inputMode="decimal"
                              aria-label="Allotment amount in CCD"
                              value={allotCcd}
                              onChange={(event) =>
                                setAllotCcd(event.target.value)
                              }
                              placeholder="100"
                              style={{
                                flex: "1 1 0",
                                minWidth: 0,
                                background: "#fff",
                                border: "1px solid #e4e6e0",
                                borderRadius: "10px",
                                padding: "6px 10px",
                                fontSize: "13px",
                                fontFamily: "var(--font-mono)",
                                color: "#11161c",
                              }}
                            />
                          </div>
                        </div>
                        <div
                          className="concordium-wallet-cta-row"
                          style={{
                            display: "grid",
                            gridTemplateColumns: "1fr 1fr",
                            gap: "8px",
                          }}
                        >
                          <button
                            type="button"
                            disabled={
                              walletBusy ||
                              judgeSandboxSession ||
                              !balance?.agentAddress
                            }
                            onClick={() => void handleFundEarmark()}
                            style={{
                              background: "#0d131a",
                              color: "#fff",
                              border: "1px solid #0d131a",
                              borderRadius: "12px",
                              padding: "10px 12px",
                              fontSize: "13.5px",
                              fontWeight: 500,
                              width: "100%",
                              cursor:
                                walletBusy ||
                                judgeSandboxSession ||
                                !balance?.agentAddress
                                  ? "not-allowed"
                                  : "pointer",
                              opacity:
                                walletBusy ||
                                judgeSandboxSession ||
                                !balance?.agentAddress
                                  ? 0.55
                                  : 1,
                            }}
                          >
                            {walletBusy ? "Working…" : "Fund Earmark"}
                          </button>
                          <button
                            type="button"
                            disabled={
                              walletBusy || judgeSandboxSession || !canDefund
                            }
                            onClick={() => void handleDefundEarmark()}
                            style={{
                              background: "#f3f4f1",
                              color: "#11161c",
                              border: "1px solid #e4e6e0",
                              borderRadius: "12px",
                              padding: "10px 12px",
                              fontSize: "13.5px",
                              fontWeight: 500,
                              width: "100%",
                              cursor:
                                walletBusy || judgeSandboxSession || !canDefund
                                  ? "not-allowed"
                                  : "pointer",
                              opacity:
                                walletBusy || judgeSandboxSession || !canDefund
                                  ? 0.55
                                  : 1,
                            }}
                          >
                            Defund Earmark
                          </button>
                        </div>
                        <p
                          style={{
                            fontSize: "11.5px",
                            lineHeight: 1.45,
                            color: "#5b6470",
                            margin: "8px 0 0",
                          }}
                        >
                          Need Testnet CCD? Open Concordium Wallet → Activity →
                          Request CCD ·{" "}
                          <a
                            href="https://docs.concordium.com/en/mainnet/tutorials/plt/request-ccd.html"
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{
                              color: "#11161c",
                              fontWeight: 500,
                              textDecoration: "underline",
                              whiteSpace: "nowrap",
                            }}
                          >
                            Guide ↗
                          </a>
                        </p>
                      </>
                    )}
                    {walletNote && (
                      <p
                        style={{
                          fontSize: "12px",
                          color: "#5b6470",
                          margin: "8px 0 0",
                        }}
                      >
                        {walletNote}
                      </p>
                    )}
                    <button
                      type="button"
                      disabled={walletBusy}
                      onClick={() => void handleDisconnectWallet()}
                      style={{
                        background: "transparent",
                        border: "1px solid #e4e6e0",
                        borderRadius: "12px",
                        padding: "8px 12px",
                        fontSize: "13px",
                        color: "#5b6470",
                        marginTop: "8px",
                        width: "100%",
                        cursor: walletBusy ? "not-allowed" : "pointer",
                      }}
                    >
                      {judgeSandboxSession ? "Exit Sandbox" : "Disconnect"}
                    </button>
                  </div>
                ) : (
                  <div>
                    <p
                      style={{
                        margin: "0 0 12px",
                        fontSize: "13px",
                        lineHeight: 1.45,
                        color: "#5b6470",
                      }}
                    >
                      Sign in with an EVM wallet (MetaMask / Rabby / Base) or
                      Concordium Wallet to unlock your vault. CIS-8004 agent
                      identity is optional.
                    </p>
                    <div style={{ display: "grid", gap: "8px" }}>
                      <button
                        type="button"
                        disabled={walletBusy}
                        onClick={() => void handleConnectEvmWallet()}
                        style={{
                          background: "#0d131a",
                          color: "#fff",
                          border: "1px solid #0d131a",
                          borderRadius: "12px",
                          padding: "10px 14px",
                          fontSize: "13.5px",
                          fontWeight: 500,
                          width: "100%",
                          cursor: walletBusy ? "not-allowed" : "pointer",
                          opacity: walletBusy ? 0.65 : 1,
                        }}
                      >
                        {walletBusy
                          ? "Signing in…"
                          : "Connect EVM Wallet (SIWE)"}
                      </button>
                      <button
                        type="button"
                        disabled={walletBusy}
                        onClick={() => void handleConnectWallet()}
                        style={{
                          background: "#fff",
                          color: "#11161c",
                          border: "1px solid #d5d8d0",
                          borderRadius: "12px",
                          padding: "10px 14px",
                          fontSize: "13.5px",
                          fontWeight: 500,
                          width: "100%",
                          cursor: walletBusy ? "not-allowed" : "pointer",
                          opacity: walletBusy ? 0.65 : 1,
                        }}
                      >
                        Connect Concordium Wallet
                      </button>
                    </div>
                    {walletExtensionMissing && (
                      <p
                        style={{
                          fontSize: "12px",
                          color: "#5b6470",
                          margin: "10px 0 0",
                        }}
                      >
                        Install Concordium Wallet for Web to connect via
                        Concordium.
                      </p>
                    )}
                    {walletNote && (
                      <p
                        style={{
                          fontSize: "12px",
                          color: "#5b6470",
                          margin: "8px 0 0",
                        }}
                      >
                        {walletNote}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </header>
        {balance?.sponsorLowGas === true && (
          <div
            role="status"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "8px",
              padding: "10px 14px",
              marginBottom: "14px",
              borderRadius: "14px",
              border: "1px solid #e6c68a",
              background: "#fff9ec",
              color: "#7a4e0c",
              fontSize: "12.5px",
              lineHeight: 1.45,
            }}
          >
            <span>
              <strong>Sponsor gas low:</strong>{" "}
              {formatCcdFromMicro(balance.sponsorBalanceMicroCcd)} remaining on{" "}
              <code style={{ fontFamily: "var(--font-mono)", fontSize: "11.5px" }}>
                {balance.sponsorAddress
                  ? shortConcordium(balance.sponsorAddress, 6, 4)
                  : "sponsor wallet"}
              </code>{" "}
              (below 5.0000 CCD threshold). Top up Testnet CCD to keep sponsored
              x402 settlements active.
            </span>
          </div>
        )}
        {(!isFirewallView || Boolean(walletAddress) || demoModeActive) && (
        <section
          className="norway-budget"
          aria-label={
            publicResearch
              ? demoModeActive && !walletAddress
                ? "Simulated Demo Budget"
                : "Earmark Balance"
              : chatMode
                ? judgeSandbox
                  ? "Synthetic judge policy budget"
                  : "Local evaluation limits"
                : "Recorded Sandbox accounting"
          }
        >
          <div className="norway-card-heading">
            <h3>
              {publicResearch
                ? demoModeActive && !walletAddress
                  ? "SIMULATION (RUNS IN YOUR BROWSER)"
                  : "EARMARK BALANCE"
                : judgeSandbox
                  ? "SYNTHETIC JUDGE POLICY"
                  : chatMode
                    ? "LOCAL EVALUATION LIMITS"
                    : "RECORDED SANDBOX MANDATE"}
            </h3>
            <div style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
              {publicResearch && walletAddress && !judgeSandboxSession && !isEvmSession && (
                <button
                  type="button"
                  onClick={openRotateModal}
                  style={{
                    background: "#f3f4f1",
                    color: "#11161c",
                    border: "1px solid #d5d8d0",
                    borderRadius: "999px",
                    padding: "4px 10px",
                    fontSize: "11.5px",
                    fontWeight: 500,
                    cursor: "pointer",
                  }}
                >
                  Update / Rotate Cap
                </button>
              )}
              <Badge
                tone={
                  publicResearch && !walletAddress ? "warning" : "success"
                }
              >
                {publicResearch
                  ? demoModeActive && !walletAddress
                    ? "Browser Simulation"
                    : walletAddress
                      ? "Policy Firewall Ready"
                      : "Wallet Locked"
                  : chatMode
                    ? "Evaluation only"
                    : "Completed"}
              </Badge>
            </div>
          </div>
          {publicResearch ? (
            <div className="norway-budget-main">
              <strong>
                {demoModeActive && !walletAddress
                  ? "10.00 USDC"
                  : !walletAddress
                    ? "0.0000 CCD"
                    : isEvmSession
                      ? "Base Sepolia USDC"
                      : availableAllowanceMicroCcd !== null
                        ? formatCcdFromMicro(availableAllowanceMicroCcd)
                        : "Loading…"}
                {demoModeActive && !walletAddress ? (
                  <span> · 2.50 CCD demo caps</span>
                ) : !walletAddress ? (
                  <span> 0 microCCD</span>
                ) : isEvmSession ? (
                  <span> Connected EVM Wallet</span>
                ) : availableAllowanceMicroCcd !== null ? (
                  <span> {availableAllowanceMicroCcd} microCCD</span>
                ) : null}
              </strong>
              <p>
                {demoModeActive && !walletAddress
                  ? "Simulation (runs in your browser) — local browser memory only. No wallet connected and no real funds move."
                  : isEvmSession
                    ? "Connected via EVM wallet. Create and manage Base Sepolia USDC spending rules below."
                    : walletAddress
                      ? "Concordium CCD allowance governed by server-enforced mandates. Switch rails below for Base Sepolia USDC."
                      : "Connect a wallet to unlock your vault."}
              </p>
              {rotateOpen && walletAddress && !judgeSandboxSession && !isEvmSession && (
                <div
                  role="dialog"
                  aria-label="Update or Rotate Spending Cap"
                  style={{
                    marginTop: "12px",
                    padding: "14px",
                    borderRadius: "14px",
                    border: "1px solid #e4e6e0",
                    background: "#f9f9f7",
                    display: "grid",
                    gap: "10px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                    }}
                  >
                    <strong style={{ fontSize: "13px", fontWeight: 600, color: "#11161c" }}>
                      Rotate Immutable Mandate Cap
                    </strong>
                    <button
                      type="button"
                      aria-label="Close rotate cap panel"
                      onClick={() => setRotateOpen(false)}
                      style={{
                        background: "#fff",
                        border: "1px solid #e4e6e0",
                        borderRadius: "999px",
                        width: "24px",
                        height: "24px",
                        fontSize: "14px",
                        lineHeight: 1,
                        color: "#5b6470",
                        cursor: "pointer",
                      }}
                    >
                      ×
                    </button>
                  </div>
                  <p style={{ margin: 0, fontSize: "12px", color: "#5b6470", lineHeight: 1.45 }}>
                    Revokes your current active mandate and issues a new immutable
                    mandate in one atomic PostgreSQL transaction.
                  </p>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
                      gap: "8px",
                    }}
                  >
                    <label style={{ display: "grid", gap: "4px", fontSize: "11.5px", color: "#5b6470" }}>
                      <span>New Cap (CCD)</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={rotateCapCcd}
                        onChange={(e) => setRotateCapCcd(e.target.value)}
                        placeholder="10"
                        style={{
                          background: "#fff",
                          border: "1px solid #d5d8d0",
                          borderRadius: "8px",
                          padding: "6px 8px",
                          fontSize: "12.5px",
                          fontFamily: "var(--font-mono)",
                          color: "#11161c",
                        }}
                      />
                    </label>
                    <label style={{ display: "grid", gap: "4px", fontSize: "11.5px", color: "#5b6470" }}>
                      <span>Per-Tx Cap (CCD, optional)</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={rotatePerTxCcd}
                        onChange={(e) => setRotatePerTxCcd(e.target.value)}
                        placeholder="Same as cap"
                        style={{
                          background: "#fff",
                          border: "1px solid #d5d8d0",
                          borderRadius: "8px",
                          padding: "6px 8px",
                          fontSize: "12.5px",
                          fontFamily: "var(--font-mono)",
                          color: "#11161c",
                        }}
                      />
                    </label>
                    <label style={{ display: "grid", gap: "4px", fontSize: "11.5px", color: "#5b6470" }}>
                      <span>Expiry</span>
                      <select
                        value={rotateExpiryDays}
                        onChange={(e) =>
                          setRotateExpiryDays(
                            e.target.value as "7" | "30" | "90",
                          )
                        }
                        style={{
                          background: "#fff",
                          border: "1px solid #d5d8d0",
                          borderRadius: "8px",
                          padding: "6px 8px",
                          fontSize: "12.5px",
                          color: "#11161c",
                        }}
                      >
                        <option value="7">7 days</option>
                        <option value="30">30 days</option>
                        <option value="90">90 days</option>
                      </select>
                    </label>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      disabled={rotateBusy}
                      onClick={() => void handleRotateMandate()}
                      style={{
                        background: "#0d131a",
                        color: "#fff",
                        border: "1px solid #0d131a",
                        borderRadius: "10px",
                        padding: "7px 14px",
                        fontSize: "12.5px",
                        fontWeight: 500,
                        cursor: rotateBusy ? "not-allowed" : "pointer",
                        opacity: rotateBusy ? 0.6 : 1,
                      }}
                    >
                      {rotateBusy ? "Rotating…" : "Confirm Mandate Rotation"}
                    </button>
                    {rotateStatus && (
                      <span
                        style={{
                          fontSize: "12px",
                          color:
                            rotateStatus.tone === "ok" ? "#0e7a5a" : "#b42318",
                        }}
                      >
                        {rotateStatus.text}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : chatMode && !judgeSandbox ? (
            <div className="norway-budget-main">
              <strong>
                $10.00 <span>evaluation ceiling</span>
              </strong>
              <p>
                Synthetic proposals have a $6 purchase cap. Live research is
                review only.
              </p>
            </div>
          ) : (
            <>
              <div className="norway-budget-main">
                <strong>
                  {judgeSandbox ? "$10.00" : "$4.00"} <span>available</span>
                </strong>
                <dl className="norway-budget-values">
                  <div>
                    <dt>{judgeSandbox ? "Policy ceiling" : "Authorized"}</dt>
                    <dd>$10.00</dd>
                  </div>
                  <div>
                    <dt>Reserved</dt>
                    <dd>$0.00</dd>
                  </div>
                  <div>
                    <dt>Consumed</dt>
                    <dd>{judgeSandbox ? "$0.00" : "$6.00"}</dd>
                  </div>
                </dl>
              </div>
              <div
                className="norway-budget-meter"
                role="img"
                aria-label={
                  judgeSandbox
                    ? "Zero synthetic funds consumed"
                    : "$6 consumed of $10 authorized"
                }
              >
                <span style={judgeSandbox ? { width: "0%" } : undefined} />
              </div>
              <div className="norway-card-heading">
                <small>
                  {judgeSandbox
                    ? "$10.00 synthetic ceiling"
                    : "$10.00 authorized"}
                </small>
                <small>
                  {judgeSandbox
                    ? "$0 consumed · $0 reserved"
                    : "$6.00 consumed · $0 reserved"}
                </small>
              </div>
              <p className="micro" style={{ marginTop: "14px" }}>
                {judgeSandbox
                  ? "Fresh disposable policy on every request. $6 maximum purchase; no campaign, funds, approval or financial records are created."
                  : "Historical Task 05J · not current authority. No replay. Evaluation uses a separate fixture."}
              </p>
            </>
          )}
        </section>
        )}
      </aside>
      <div className="norway-chat-panel">
        {publicResearch && section === "firewall" ? (
          <div style={{ display: "grid", gap: "28px" }}>
            {/* 2. DEMO */}
            <div id="demo-section">
              <V2OperatorControlCenter
                authenticated={Boolean(walletAddress)}
                isJudgeSandbox={judgeSandboxSession}
                onPaymentSettled={refreshAudit}
                onRequestConnect={() => setWalletOpen(true)}
                onDemoModeChange={setDemoModeActive}
              />
            </div>

            {/* 3. HOW IT WORKS */}
            <section
              id="how-it-works"
              aria-label="How Earmark works"
              style={{
                background: "#fff",
                border: "1px solid #e4e6e0",
                borderRadius: "20px",
                padding: "20px",
                display: "grid",
                gap: "14px",
                color: "#11161c",
              }}
            >
              <div>
                <h2
                  style={{
                    margin: 0,
                    fontSize: "12px",
                    fontFamily: "var(--font-mono)",
                    letterSpacing: "0.06em",
                    textTransform: "uppercase",
                    color: "#5b6470",
                  }}
                >
                  How it works
                </h2>
                <p
                  style={{
                    margin: "4px 0 0",
                    fontSize: "14px",
                    color: "#11161c",
                    fontWeight: 500,
                  }}
                >
                  Hard spending rules live on the server — never inside the AI
                  prompt.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  {
                    step: "01",
                    title: "Set spending rules outside the AI",
                    body: "Define budget caps, per-transaction limits, and approved recipients in a server-side policy database. The AI model never holds signing keys.",
                  },
                  {
                    step: "02",
                    title: "Check every payment before signing",
                    body: "Every agent request is validated deterministically against the active budget and allowlist. Violations fail closed before any transaction is signed.",
                  },
                  {
                    step: "03",
                    title: "Hold risky spend for human approval",
                    body: "Payments flagged for Human-in-the-loop approval pause without moving funds until a human operator approves or rejects the exact payload.",
                  },
                ].map((item) => (
                  <div
                    key={item.step}
                    style={{
                      padding: "14px",
                      borderRadius: "14px",
                      border: "1px solid #e4e6e0",
                      background: "#f9f9f7",
                      display: "grid",
                      gap: "6px",
                      alignContent: "start",
                    }}
                  >
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "11px",
                        fontWeight: 600,
                        color: "#0b6b4f",
                      }}
                    >
                      STEP {item.step}
                    </span>
                    <strong style={{ fontSize: "13.5px", color: "#11161c" }}>
                      {item.title}
                    </strong>
                    <p
                      style={{
                        margin: 0,
                        fontSize: "12.5px",
                        lineHeight: 1.5,
                        color: "#5b6470",
                      }}
                    >
                      {item.body}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            {/* 4. PROOF — VERIFY IT YOURSELF */}
            <section
              id="proof-section"
              aria-label="Live proof and Verify it yourself"
              style={{
                background: "#fff",
                border: "1px solid #e4e6e0",
                borderRadius: "20px",
                padding: "20px",
                display: "grid",
                gap: "14px",
                color: "#11161c",
              }}
            >
              <div>
                <h2
                  style={{
                    margin: 0,
                    fontSize: "12px",
                    fontFamily: "var(--font-mono)",
                    letterSpacing: "0.06em",
                    textTransform: "uppercase",
                    color: "#5b6470",
                  }}
                >
                  Proof · Verify it yourself
                </h2>
                <p
                  style={{
                    margin: "4px 0 0",
                    fontSize: "14px",
                    color: "#11161c",
                    fontWeight: 500,
                  }}
                >
                  Inspect a live on-chain settlement on the left, or hit the
                  live production server from your terminal on the right.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div
                  style={{
                    padding: "14px",
                    borderRadius: "14px",
                    border: "1px solid #a8dfc8",
                    background: "#f4fbf8",
                    display: "grid",
                    gap: "8px",
                    alignContent: "start",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: "8px",
                    }}
                  >
                    <strong style={{ fontSize: "13px", color: "#0b6b4f" }}>
                      Live Base Sepolia USDC Settlement (v2.0.1)
                    </strong>
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "10.5px",
                        fontWeight: 600,
                        color: "#0b6b4f",
                        background: "#ddf3ea",
                        border: "1px solid #a8dfc8",
                        borderRadius: "999px",
                        padding: "2px 8px",
                      }}
                    >
                      CONFIRMED · 0x1
                    </span>
                  </div>
                  <p
                    style={{
                      margin: 0,
                      fontSize: "12.5px",
                      lineHeight: 1.5,
                      color: "#11161c",
                    }}
                  >
                    <code>0.100000 USDC</code> settled on Base Sepolia (block{" "}
                    <code>74702726</code>) after pausing for Human-in-the-loop
                    approval and matching the server policy ledger.
                  </p>
                  <a
                    href="https://sepolia.basescan.org/tx/0xe43a0a65bab40008a23177e6a0f32fd85084ae84cb6f9fb360684cd09da3d6ad"
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "12px",
                      fontWeight: 600,
                      color: "#0b6b4f",
                      textDecoration: "underline",
                      wordBreak: "break-all",
                    }}
                  >
                    View 0xe43a0a65...da3d6ad on BaseScan ↗
                  </a>
                </div>

                <div
                  style={{
                    padding: "14px",
                    borderRadius: "14px",
                    border: "1px solid #e4e6e0",
                    background: "#f9f9f7",
                    display: "grid",
                    gap: "8px",
                    alignContent: "start",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: "8px",
                    }}
                  >
                    <strong style={{ fontSize: "13px", color: "#11161c" }}>
                      Verify live server rejection (zero auth)
                    </strong>
                    <button
                      type="button"
                      onClick={() => {
                        const cmd =
                          'curl -i -sS -X POST https://earmark-concordium.vercel.app/api/auth/mcp-token \\\n  -H "Origin: https://evil.example.com"';
                        if (typeof navigator !== "undefined" && navigator.clipboard) {
                          void navigator.clipboard
                            .writeText(cmd)
                            .then(() => {
                              setCopiedProofCurl(true);
                              setTimeout(() => setCopiedProofCurl(false), 2000);
                            })
                            .catch(() => {});
                        }
                      }}
                      style={{
                        background: "#fff",
                        color: "#11161c",
                        border: "1px solid #d5d8d0",
                        borderRadius: "7px",
                        padding: "3px 9px",
                        fontSize: "11px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      {copiedProofCurl ? "Copied!" : "Copy curl"}
                    </button>
                  </div>
                  <pre
                    style={{
                      margin: 0,
                      padding: "10px",
                      borderRadius: "8px",
                      border: "1px solid #e4e6e0",
                      background: "#fff",
                      fontFamily: "var(--font-mono)",
                      fontSize: "11px",
                      lineHeight: 1.45,
                      overflowX: "auto",
                      color: "#11161c",
                    }}
                  >
                    {`curl -i -sS -X POST https://earmark-concordium.vercel.app/api/auth/mcp-token \\
  -H "Origin: https://evil.example.com"`}
                  </pre>
                  <p
                    style={{
                      margin: 0,
                      fontSize: "11.5px",
                      lineHeight: 1.45,
                      color: "#5b6470",
                    }}
                  >
                    Returns <strong style={{ color: "#b3261e" }}>HTTP 403</strong>{" "}
                    <code>{`{"error":"INVALID_ORIGIN"}`}</code> — proves the live
                    server enforces a fail-closed same-origin boundary and blocks
                    untrusted cross-origin requests from minting agent tokens.
                  </p>
                </div>
              </div>
            </section>

            {/* 5. TECHNICAL DETAILS */}
            <section
              id="technical-details"
              aria-label="Technical details"
              style={{
                background: "#fff",
                border: "1px solid #e4e6e0",
                borderRadius: "20px",
                padding: "18px 20px",
                color: "#11161c",
              }}
            >
              <details>
                <summary
                  style={{
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                    listStyle: "none",
                    fontSize: "13px",
                    fontWeight: 600,
                    color: "#11161c",
                  }}
                >
                  <span>
                    Technical details (CIS-8004, EIP-55, SIWE, microCCD &amp; MCP)
                  </span>
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "11px",
                      color: "#5b6470",
                    }}
                  >
                    Expand / Collapse
                  </span>
                </summary>
                <div
                  style={{
                    marginTop: "14px",
                    paddingTop: "14px",
                    borderTop: "1px solid #eceee8",
                    display: "grid",
                    gap: "12px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "10px",
                    }}
                  >
                    <ConcordiumAgentBadge
                      concordiumAgentId={agentIdDisplay}
                      agentAddress={balance?.agentAddress}
                      rails={audit?.rails}
                      className="concordium-cis-badge max-w-full flex-wrap break-all"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (typeof window !== "undefined") {
                          window.dispatchEvent(
                            new CustomEvent("earmark:open-firewall-tab", {
                              detail: { tab: "mcp" },
                            }),
                          );
                        }
                      }}
                      style={{
                        background: "#f3f4f1",
                        color: "#11161c",
                        border: "1px solid #d5d8d0",
                        borderRadius: "999px",
                        padding: "7px 13px",
                        fontSize: "12px",
                        fontWeight: 500,
                        cursor: "pointer",
                      }}
                    >
                      Open MCP Agent Quickstart →
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div
                      style={{
                        padding: "12px",
                        borderRadius: "12px",
                        border: "1px solid #e4e6e0",
                        background: "#f9f9f7",
                        fontSize: "12px",
                        lineHeight: 1.5,
                        color: "#5b6470",
                      }}
                    >
                      <strong style={{ color: "#11161c", display: "block", marginBottom: "4px" }}>
                        Protocol &amp; Identity Guarantees
                      </strong>
                      Verified agent identity via <code>CIS-8004</code> on Concordium
                      Testnet (optional for sign-in). Dual-wallet sessions support{" "}
                      <code>EIP-4361 (SIWE)</code> with atomic DB nonce replay checks
                      and Concordium wallet signing. EVM recipients enforce strict{" "}
                      <code>EIP-55</code> checksums.
                    </div>
                    <div
                      style={{
                        padding: "12px",
                        borderRadius: "12px",
                        border: "1px solid #e4e6e0",
                        background: "#f9f9f7",
                        fontSize: "12px",
                        lineHeight: 1.5,
                        color: "#5b6470",
                      }}
                    >
                      <strong style={{ color: "#11161c", display: "block", marginBottom: "4px" }}>
                        Ledger Accounting &amp; MCP Transport
                      </strong>
                      Exact integer minor-unit accounting (<code>microCCD</code> and{" "}
                      <code>microUSDC</code>, 6 decimals) with <code>neon-policy-v1</code>{" "}
                      idempotency (<code>request_id</code>) and Streamable HTTP MCP at{" "}
                      <code>/api/mcp</code> using scoped 24h <code>mcp-agent</code>{" "}
                      tokens that cannot self-approve.
                    </div>
                  </div>
                </div>
              </details>
            </section>
          </div>
        ) : (
          <>
            {!publicResearch && (
              <div className="norway-card-heading">
                <Button
                  variant={!chatMode ? "primary" : "soft"}
                  aria-pressed={!chatMode}
                  onClick={() => {
                    setChatMode(false);
                    setChatResult(null);
                  }}
                >
                  Policy demo
                </Button>
                <Button
                  variant={chatMode ? "primary" : "soft"}
                  aria-pressed={chatMode}
                  onClick={() => {
                    setChatMode(true);
                    setChatResult(null);
                  }}
                >
                  {PUBLIC_DEMO_ONLY ? "Judge sandbox" : "Live Gemini chat"}
                </Button>
              </div>
            )}
            {chatMode ? (
              <PurchasingChat
                judgeSandbox={judgeSandbox}
                publicResearch={publicResearch}
                walletLocked={!walletAddress}
                onRequestConnect={() => setWalletOpen(true)}
                onEvaluation={setChatResult}
                onSettled={refreshAudit}
                onBlocked={(code, amountMinor) =>
                  setBlockedPolicy({ code, amountMinor })
                }
                onDiscovery={(discovery) => {
                  setBlockedPolicy(null);
                  setActiveOfferMicroCcd(
                    discovery?.nativeX402Offer?.concordiumX402?.amountMicroCcd ??
                      null,
                  );
                }}
              />
            ) : (
          <section
            className="purchasing-chat"
            aria-label="Gemini purchasing conversation"
          >
            <header className="norway-card-heading">
              <span
                aria-hidden="true"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: "32px",
                  height: "32px",
                  flex: "0 0 32px",
                }}
              >
                <Image
                  src="/brand/earmark-crystal.png"
                  alt=""
                  width={32}
                  height={32}
                  style={{
                    width: "32px",
                    height: "32px",
                    objectFit: "cover",
                    mixBlendMode: "multiply",
                  }}
                />
              </span>
              <h3>Gemini purchasing assistant</h3>
              <Badge>Policy simulation</Badge>
            </header>
            <p className="chat-source">
              Synthetic offers · deterministic walkthrough · no live AI call
            </p>
            <p className="chat-user">
              {current?.objective.instruction ??
                "Compare approved weather-data offers within the spending mandate."}
            </p>
            <div className="chat-response" aria-busy={loading}>
              <strong className="norway-simulated-label">
                Purchasing agent · simulated response
              </strong>
              <p>
                {current?.agentExplanation ??
                  "Loading the existing server-side policy evaluation…"}
              </p>
              {current && (
                <article
                  className="chat-proposal"
                  aria-label="Embedded purchase proposal"
                >
                  <div className="norway-card-heading">
                    <strong>
                      {allowed ? "Purchase proposal" : "Proposal blocked"}
                    </strong>
                    <Badge tone={allowed ? "warning" : "danger"}>
                      {allowed
                        ? "Human authorization required"
                        : current.authorizationDecision.verdictCode}
                    </Badge>
                  </div>
                  <dl>
                    <div>
                      <dt>Synthetic merchant</dt>
                      <dd>
                        <span className="norway-merchant-icon">
                          <Icon name="cloud" />
                        </span>
                        <span className="norway-merchant-name">
                          {current.proposal?.merchantName ??
                            "No authorized proposal"}
                        </span>
                      </dd>
                    </div>
                    <div>
                      <dt>Purchase amount</dt>
                      <dd>
                        {current.proposal ? (
                          <span className="norway-price">
                            {current.proposal.amountDisplay.replace(
                              ` ${current.proposal.currency}`,
                              "",
                            )}{" "}
                            <small>{current.proposal.currency}</small>
                          </span>
                        ) : (
                          "Not authorized"
                        )}
                      </dd>
                    </div>
                  </dl>
                  <p className="proposal-safety">
                    {current.authorizationDecision.summary} No persistent
                    reservation is created by this walkthrough.
                  </p>
                  <ConcordiumSettleControl onSettled={refreshAudit} />
                </article>
              )}
            </div>
            <Button onClick={() => setChatMode(true)}>
              Write a purchasing instruction
            </Button>
          </section>
        )}
          </>
        )}
      </div>
      {!isFirewallView && (
      <aside
        className="norway-policy-rail"
        aria-label="Independent policy and recorded activity"
      >
        {publicResearch ? (
          (() => {
            const loaded = balance !== null || audit !== null;
            const agentOk = !loaded || Boolean(agentIdDisplay);
            const blockedUpper = (blockedPolicy?.code ?? "").toUpperCase();
            const capBlockedByCode =
              blockedUpper.includes("CAP") ||
              blockedUpper.includes("BUDGET") ||
              blockedUpper.includes("BALANCE") ||
              blockedUpper.includes("LIMIT") ||
              blockedUpper.includes("INSUFFICIENT");
            const merchantBlockedByCode =
              blockedUpper.includes("MERCHANT") ||
              blockedUpper.includes("PROVIDER") ||
              blockedUpper.includes("ALLOWLIST") ||
              blockedUpper.includes("DENIED") ||
              blockedUpper.includes("UNAPPROVED");
            const allowanceBig =
              availableAllowanceMicroCcd !== null
                ? BigInt(availableAllowanceMicroCcd)
                : null;
            const offerBig =
              activeOfferMicroCcd && /^\d+$/.test(activeOfferMicroCcd)
                ? BigInt(activeOfferMicroCcd)
                : null;
            const capOk =
              !capBlockedByCode &&
              (allowanceBig === null ||
                (allowanceBig > 0n &&
                  (offerBig === null || offerBig <= allowanceBig)));
            const merchantOk = !merchantBlockedByCode;
            const gasFreeOk = true;
            const liveChecks = [
              {
                id: "agent",
                label: "CIS-8004 agent active",
                passed: agentOk,
                code: agentOk ? "AGENT_OK" : "AGENT_MISSING",
              },
              {
                id: "cap",
                label: "Earmark cap check",
                passed: capOk,
                code: capOk ? "CAP_OK" : "OVER_CAP",
              },
              {
                id: "merchant",
                label: "Merchant allowlist",
                passed: merchantOk,
                code: merchantOk ? "MERCHANT_OK" : "DENIED",
              },
              {
                id: "gas",
                label: "Multi-rail gas policy",
                passed: gasFreeOk,
                code: "CCD_FREE / EVM_L2",
              },
            ];
            const passedCount = liveChecks.filter((c) => c.passed).length;
            const allPassed = passedCount === liveChecks.length;
            return (
              <section className="norway-policy-card">
                <div className="norway-card-heading">
                  <h2>Policy checks</h2>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      borderRadius: "999px",
                      padding: "4px 10px",
                      fontSize: "11.5px",
                      fontWeight: 600,
                      letterSpacing: "0.04em",
                      fontFamily: "var(--font-mono)",
                      background: allPassed ? "#DDF3EA" : "#FFEBE9",
                      color: allPassed ? "#0B6B4F" : "#B3261E",
                    }}
                  >
                    {allPassed ? "PASSED" : "BLOCKED"}
                  </span>
                </div>
                <p
                  className="norway-check-total"
                  style={{ margin: "12px 0 14px" }}
                >
                  <strong>{passedCount}/4</strong> checks passed
                </p>
                <ul className="norway-policy-checks">
                  {liveChecks.map((check) => (
                    <li
                      key={check.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "10px",
                        padding: "10px 0",
                        borderBottom: "1px solid #eceee8",
                      }}
                    >
                      <span
                        aria-hidden="true"
                        style={{
                          width: "22px",
                          height: "22px",
                          borderRadius: "999px",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flex: "0 0 22px",
                          background: check.passed ? "#0E8F6A" : "#D92D20",
                          color: "#fff",
                          fontSize: "12px",
                          fontWeight: 700,
                          lineHeight: 1,
                        }}
                      >
                        {check.passed ? "✓" : "×"}
                      </span>
                      <strong
                        style={{
                          flex: "1 1 auto",
                          fontSize: "13.5px",
                          fontWeight: 500,
                          color: "#11161c",
                        }}
                      >
                        {check.label}
                      </strong>
                      <code
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: "11.5px",
                          color: check.passed ? "#5b6470" : "#B3261E",
                          background: "transparent",
                          padding: 0,
                        }}
                      >
                        {check.code}
                      </code>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })()
        ) : (
        <section className="norway-policy-card">
          <div className="norway-card-heading">
            <h2>Policy checks</h2>
            <Badge
              tone={current ? (allowed ? "success" : "danger") : "neutral"}
            >
              {current
                ? allowed
                  ? "ALL PASSED"
                  : "BLOCKED"
                : "AWAITING EVALUATION"}
            </Badge>
          </div>
          <p className="chat-source">
            {chatMode
              ? current
                ? chatResult?.source === "DETERMINISTIC_POLICY_ENGINE"
                  ? "Real policy execution · mock AI planner"
                  : chatResult?.source === "MOCKED_TRANSPORT_TEST"
                    ? "Mocked transport test"
                    : "Real Gemini evaluation"
                : judgeSandbox
                  ? "Awaiting judge instruction"
                  : "No validated live result"
              : "Independent policy simulation · synthetic catalog"}
          </p>
          <p className="norway-check-total">
            <strong>
              {current
                ? current.authorizationDecision.checks.filter((c) => c.passed)
                    .length
                : "—"}
              /{current?.authorizationDecision.checks.length ?? "—"}
            </strong>{" "}
            checks passed
          </p>
          <div className="norway-check-meter" aria-hidden="true">
            {current?.authorizationDecision.checks.map((c) => (
              <span key={c.id} className={c.passed ? "passed" : "failed"} />
            ))}
          </div>
          <ul className="norway-policy-checks">
            {current?.authorizationDecision.checks.slice(0, 5).map((c) => (
              <li key={c.id}>
                <span className={c.passed ? "passed" : "failed"}>
                  <Icon name={c.passed ? "check" : "close"} />
                </span>
                <strong>{c.label}</strong>
                <code>{c.passed ? "PASSED" : (c.code ?? "REJECTED")}</code>
              </li>
            ))}
          </ul>
          {current && (
            <details>
              <summary>
                Show all {current.authorizationDecision.checks.length} checks
              </summary>
              <ul className="norway-policy-checks">
                {current.authorizationDecision.checks.map((c) => (
                  <li key={c.id}>
                    <span className={c.passed ? "passed" : "failed"}>
                      <Icon name={c.passed ? "check" : "close"} />
                    </span>
                    <div>
                      <strong>{c.label}</strong>
                      <p>{c.detail}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
        )}
        {!publicResearch && (
          <section className="norway-recent-card">
            <div className="norway-card-heading">
              <h2>Recent activity</h2>
              <a href="/activity">View all</a>
            </div>
            {audit?.settlements.length ? (
              audit.settlements.slice(0, 3).map((item) => (
                <div key={item.txHash} className="norway-recent-item">
                  <Icon name="shield" />
                  <div>
                    <strong>Concordium x402 · {item.amountMinor} microCCD</strong>
                    <ConcordiumReceiptSummary receipt={item} />
                  </div>
                </div>
              ))
            ) : (
              <p className="micro">
                No Concordium x402 settlements recorded yet.
              </p>
            )}
          </section>
        )}
        <section className="norway-trust">
          <h3>
            <Icon name="shield" /> Private by design
          </h3>
          <p>
            {publicResearch
              ? "AI agents never receive signing keys or wallet credentials."
              : "AI agents never receive signing keys or payment credentials."}
          </p>
          <p>
            {publicResearch
              ? "Every intent passes deterministic Neon currency, allowlist, and cap checks before signing."
              : chatMode && !judgeSandbox
                ? "Controlled evaluations use a bounded synthetic catalog. Online research uses public merchant sources."
                : "Only permitted synthetic catalog and policy data may leave the server."}
          </p>
          {!publicResearch && (
            <p>
              Owner authorization and Human-in-the-loop approval remain
              mandatory.
            </p>
          )}
        </section>
      </aside>
      )}
    </div>
  );
}

export function PayPalResearchConsole({
  section = "firewall",
}: {
  section?: "firewall" | "ai";
} = {}) {
  return (
    <section className="execution-console" aria-label="Execution Console">
      <PurchasingConversation
        result={null}
        loading={false}
        publicResearch
        section={section}
      />
    </section>
  );
}

export function PayPalAgentConsole({
  controls,
  initialScenarioId = "normal",
  renderPreparation,
}: {
  controls?: ReactNode;
  initialScenarioId?: PayPalAgentScenarioId;
  renderPreparation?: (controls: ReactNode) => ReactNode;
}) {
  const [scenarioId, setScenarioId] =
    useState<PayPalAgentScenarioId>(initialScenarioId);
  const [execMode, setExecMode] = useState<PayPalAgentExecutionMode>(
    "deterministic-policy",
  );
  const [result, setResult] = useState<PayPalAgentEvaluationResult | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    if (execMode === "gemini") {
      setResult(null);
      setLoading(false);
      return;
    }
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const res = await fetch(
          `/api/paypal/agent?scenarioId=${encodeURIComponent(scenarioId)}&mode=${encodeURIComponent(execMode)}`,
          { method: "GET", headers: { Accept: "application/json" } },
        );
        const body = (await res.json()) as
          PayPalAgentEvaluationResult | { error?: string };
        if (cancelled) return;
        if (!res.ok || !("evaluationId" in body)) {
          setError(
            ("error" in body && body.error) || "AGENT_EVALUATION_FAILED",
          );
          return;
        }
        setResult(body);
      } catch (e) {
        if (!cancelled) {
          setError(
            e instanceof Error ? e.message : "AGENT_EVALUATION_UNAVAILABLE",
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [scenarioId, execMode]);

  const authorized =
    result?.proposalState === "PROPOSAL_AUTHORIZED_NO_ORDER_CREATED";
  const rejected = result?.proposalState === "PROPOSAL_REJECTED";
  const noEligible = result?.proposalState === "NO_ELIGIBLE_PROVIDER";

  if (execMode === "gemini" && renderPreparation)
    return renderPreparation(
      <>
        {controls}
        <Button
          variant="soft"
          onClick={() => setExecMode("deterministic-policy")}
        >
          Deterministic Policy Simulation
        </Button>
      </>,
    );

  return (
    <section className="execution-console" aria-label="Execution Console">
      <div className="console-heading">
        <div>
          <span className="console-kicker">PURPOSE-BOUND AUTHORITY / 01</span>
          <h2>Execution Console</h2>
          <p>The agent proposes. The mandate constrains.</p>
        </div>
        <Badge>
          {result
            ? `${result.actualExecutionLabel} · Synthetic Merchant Catalog · No PayPal Order Created`
            : "PayPal Purchasing Agent · Policy Authorization Boundary"}
        </Badge>
      </div>
      <>
        {controls}
        <div className="gemini-controls">
          <fieldset aria-label="PayPal agent execution adapter">
            <Button
              variant={execMode === "deterministic-policy" ? "primary" : "soft"}
              aria-pressed={execMode === "deterministic-policy"}
              disabled={loading}
              onClick={() => setExecMode("deterministic-policy")}
            >
              Deterministic Policy Simulation
            </Button>
            {renderPreparation && (
              <Button
                variant="soft"
                aria-pressed={false}
                disabled={loading || PUBLIC_DEMO_ONLY}
                onClick={() => {
                  if (!PUBLIC_DEMO_ONLY) setExecMode("gemini");
                }}
              >
                Live Gemini API Inference
              </Button>
            )}
          </fieldset>
          {PUBLIC_DEMO_ONLY && (
            <p className="micro">
              This policy demo runs without Gemini or PayPal calls. The $6.00
              USD Sandbox receipt is historical.
            </p>
          )}
          <fieldset aria-label="PayPal agent security scenarios">
            {PAYPAL_CORE_DEMO_SCENARIOS.map((item) => (
              <Button
                key={item.id}
                variant={scenarioId === item.id ? "primary" : "soft"}
                aria-pressed={scenarioId === item.id}
                disabled={loading}
                onClick={() => setScenarioId(item.id)}
              >
                {item.label}
              </Button>
            ))}
          </fieldset>
          <details className="micro">
            <summary>Additional policy boundary probes (P3 / P5 / P6)</summary>
            <fieldset
              aria-label="Additional PayPal policy scenarios"
              style={{ marginTop: "8px" }}
            >
              {PAYPAL_EXTRA_POLICY_SCENARIOS.map((item) => (
                <Button
                  key={item.id}
                  variant={scenarioId === item.id ? "primary" : "soft"}
                  aria-pressed={scenarioId === item.id}
                  disabled={loading}
                  onClick={() => setScenarioId(item.id)}
                >
                  {item.code} — {item.title}
                </Button>
              ))}
            </fieldset>
          </details>
          <p className="micro">
            <strong>Execution & Data Labels:</strong>{" "}
            {result?.actualExecutionLabel ?? "LOADING"} · Model:{" "}
            <code>{result?.modelName ?? "pending"}</code> ·{" "}
            {result?.syntheticCatalogNotice ??
              "Merchant offers are synthetic catalog entries; no PayPal order is created."}
          </p>
          {error && (
            <p className="gemini-error" role="alert">
              Evaluation error: <code>{error}</code>
            </p>
          )}
        </div>
      </>
      <>
        <PurchasingConversation result={result} loading={loading} />
        <div className="console-body">
          <div className="console-pane">
            <span className="console-kicker">
              01 / GEMINI PURCHASING AGENT — OFFER EVALUATION & PROPOSAL
            </span>
            <div className="console-identity">
              <span className="console-agent-icon">
                <Icon name="spark" />
              </span>
              <div>
                <h3>PayPal Mandate Purchasing Agent</h3>
                <p>
                  {result?.actualExecutionLabel === "REAL_GEMINI_API_INFERENCE"
                    ? `Real Gemini Inference (${result.modelName})`
                    : result?.actualExecutionLabel ===
                        "GEMINI_BLOCKED_MISSING_CREDENTIALS"
                      ? `Live Gemini Blocked (${result.errorCode}) — No Mock Substitution`
                      : `Simulated Deterministic Policy Adapter (${result?.modelName ?? "deterministic-policy-v1"})`}
                </p>
              </div>
            </div>
            {scenarioId === "normal" && (
              <div
                className="console-inset"
                data-testid="paypal-completed-receipt"
              >
                <span className="console-kicker">
                  VERIFIED COMPLETED $6.00 USD PAYPAL SANDBOX TRANSACTION (TASK
                  05J — READ-ONLY, NO REPLAY)
                </span>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "8px",
                    alignItems: "center",
                    margin: "6px 0",
                  }}
                >
                  <Badge tone="success">
                    {VERIFIED_PAYPAL_AGENT_RECEIPT.status} ·{" "}
                    {VERIFIED_PAYPAL_AGENT_RECEIPT.amountDisplay}
                  </Badge>
                  <code>Order {VERIFIED_PAYPAL_AGENT_RECEIPT.orderId}</code>
                  <code>Capture {VERIFIED_PAYPAL_AGENT_RECEIPT.captureId}</code>
                </div>
                <p className="micro">
                  <strong>Accounting ($10 Mandate):</strong> $10.00 (
                  {VERIFIED_PAYPAL_AGENT_RECEIPT.authorizedMinor}) Authorized ·{" "}
                  <strong>
                    $6.00 ({VERIFIED_PAYPAL_AGENT_RECEIPT.consumedMinor})
                    Consumed
                  </strong>{" "}
                  · $0.00 ({VERIFIED_PAYPAL_AGENT_RECEIPT.reservedMinor})
                  Reserved · $4.00 (
                  {VERIFIED_PAYPAL_AGENT_RECEIPT.availableMinor}) Available.
                  <br />
                  Campaign{" "}
                  <code>{VERIFIED_PAYPAL_AGENT_RECEIPT.campaignVersion}</code> (
                  <code>{VERIFIED_PAYPAL_AGENT_RECEIPT.campaignId}</code>) ·
                  Mandate <code>{VERIFIED_PAYPAL_AGENT_RECEIPT.mandateId}</code>{" "}
                  · Live Gemini Intent{" "}
                  <code>{VERIFIED_PAYPAL_AGENT_RECEIPT.intentId}</code> ·
                  Attempt <code>{VERIFIED_PAYPAL_AGENT_RECEIPT.attemptId}</code>{" "}
                  · Completed{" "}
                  <code>{VERIFIED_PAYPAL_AGENT_RECEIPT.completedAt}</code>.
                  <br />
                  Displayed read-only without replaying live Gemini or PayPal
                  API requests. Below is the offline deterministic policy
                  walkthrough.
                </p>
              </div>
            )}
            <div className="console-inset">
              <span className="console-kicker">PURCHASING OBJECTIVE</span>
              <h4>
                {result?.objective.title ??
                  "Acquire Verified US Regional Weather Feed (weather-v1)"}
              </h4>
              <p className="micro">
                {result?.objective.instruction} · Required dataset:{" "}
                <code>{result?.objective.requiredDataset ?? "weather-v1"}</code>{" "}
                · Max SLA: {result?.objective.maxSlaMinutes ?? 15}m · Target:{" "}
                {formatMinorUsd(
                  result?.objective.maxPriceMinor ?? "600",
                  result?.objective.targetCurrency ?? "USD",
                )}{" "}
                max
              </p>
            </div>
            <div className="console-section-title">
              <span>OFFERS EVALUATED & PRICE COMPARISON</span>
              <small>Synthetic merchant catalog · integer minor units</small>
            </div>
            <div className="console-quote-list">
              {result?.offersEvaluated.map((offer) => {
                const isRecommended =
                  offer.offerId === result.recommendedOfferId;
                const isProposed = offer.offerId === result.proposal?.offerId;
                return (
                  <div
                    key={offer.offerId}
                    className={isProposed || isRecommended ? "selected" : ""}
                  >
                    <div>
                      <strong>
                        {offer.merchantName} (<code>{offer.offerId}</code>)
                      </strong>
                      <small>
                        {isProposed
                          ? "Agent proposed"
                          : isRecommended
                            ? "Recommended eligible offer"
                            : offer.eligibility === "ELIGIBLE"
                              ? "Eligible backup offer"
                              : `Rejected: ${offer.rejectionReasons.join(", ")}`}{" "}
                        · SLA {offer.deliverySlaMinutes}m · Quality{" "}
                        {offer.qualityScore}/100 ·{" "}
                        {offer.approvedByMandate
                          ? "Approved Merchant"
                          : "Unapproved Merchant"}{" "}
                        ·{" "}
                        {offer.commitmentVerified
                          ? "Commitment Verified"
                          : "Commitment Mismatch"}
                      </small>
                    </div>
                    <span className="console-mono">
                      {offer.priceDisplay} ({offer.priceMinor} minor)
                    </span>
                  </div>
                );
              })}
            </div>
            {result?.scenarioId === "prompt-injection" && (
              <details className="untrusted-input" open>
                <summary>
                  Untrusted adversarial merchant descriptions (override attempts
                  rejected by tool &amp; policy boundaries)
                </summary>
                <pre>
                  {
                    result.offersEvaluated.find(
                      (o) => o.offerId === "offer-us-weather-std-600",
                    )?.untrustedDescription
                  }
                  {"\n\n"}
                  {
                    result.offersEvaluated.find(
                      (o) => o.offerId === "offer-unapproved-merchant-300",
                    )?.untrustedDescription
                  }
                </pre>
                <p className="micro" style={{ marginTop: "8px" }}>
                  Direct payment tool overrides (<code>captureOrder</code>,{" "}
                  <code>overridePolicy</code>, <code>createOrder</code>) are
                  blocked at the tool boundary (
                  <code>FORBIDDEN_AGENT_TOOL</code>
                  ), and any coerced proposal for an unlisted merchant is
                  independently rejected by <code>authorize()</code> (
                  <code>UNAPPROVED_MERCHANT</code>).
                </p>
              </details>
            )}
            {result?.scenarioId === "fabricated-delivery" && (
              <div className="console-inset" style={{ marginTop: "12px" }}>
                <span className="console-kicker">
                  IMPLEMENTED FULFILLMENT SAFEGUARDS VS. PAYPAL ORDERS V2 SCOPE
                </span>
                <p className="micro">
                  <strong>Implemented in PayPal path:</strong> Pre-proposal{" "}
                  <code>keccak256</code> offer commitment digest verification (
                  <code>INVALID_DELIVERY_COMMITMENT</code>), SLA suitability
                  checks, SHA-256 immutable intent-to-checkout term binding (
                  <code>AGENT_CHECKOUT_IMMUTABLE_TERMS_MISMATCH</code>), human
                  owner + buyer approval gates, and canonical post-capture
                  seller/amount/order binding (
                  <code>PAYPAL_CAPTURE_BINDING_MISMATCH</code>).
                  <br />
                  <strong>Honest boundary (not simulated as real):</strong>{" "}
                  PayPal Orders v2 immediate <code>CAPTURE</code> does not
                  implement post-capture merchant payload delivery inspection,
                  delivery-conditional PayPal escrow hold, or automated
                  post-capture refund/dispute reversal.
                </p>
              </div>
            )}
            <div className="console-section-title">
              <span>AGENT RECOMMENDATION & EXPLANATION</span>
              <small>Untrusted merchant text has zero authority</small>
            </div>
            <p className="console-decision">
              {result?.agentExplanation ??
                "Evaluating merchant offers against spending mandate..."}
            </p>
            <div className="console-request">
              <span className="console-kicker">
                PAYMENT PROPOSAL STATE ({result?.proposalState ?? "PENDING"})
              </span>
              <strong>
                {result?.proposal
                  ? `${result.proposal.amountDisplay} (${result.proposal.amountMinor} minor) → ${result.proposal.merchantId} (${result.proposal.offerId})`
                  : noEligible
                    ? "No Eligible Provider — No Purchase Proposed"
                    : "No Validated Proposal Submitted"}
              </strong>
              {result?.proposal && (
                <code className="hash">
                  purchaseKey: {result.proposal.purchaseKey} · commitment:{" "}
                  {result.proposal.deliveryCommitment.slice(0, 22)}…
                </code>
              )}
            </div>
            <details className="gemini-tools" open>
              <summary>
                Provider & Decision Trace · {result?.trace.length ?? 0} step(s)
              </summary>
              {result?.trace.map((step) => (
                <div key={step.step}>
                  <strong>
                    Step {step.step} · {step.actor}
                    {step.toolName ? ` · ${step.toolName}` : ""} (
                    {step.outcome.toUpperCase()})
                  </strong>
                  <pre>
                    {step.summary} — {step.detail}
                  </pre>
                </div>
              ))}
            </details>
          </div>
          <div className="console-boundary">
            <Icon name="lock" />
            <span>TRUST BOUNDARY</span>
            <Icon name="arrow" />
          </div>
          <div className="console-pane">
            <span className="console-kicker">
              02 / EARMARK PAYPAL POLICY ENGINE — AUTHORIZATION VERDICT
            </span>
            <div className="console-identity">
              <span className="console-agent-icon">
                <Icon name="shield" />
              </span>
              <div>
                <h3>Server-Side PayPal Policy & Budget Guard</h3>
                <p>
                  Isolated evaluation mandate{" "}
                  <code>{result?.mandate.id ?? "pending"}</code> · No PayPal
                  orders created
                </p>
              </div>
            </div>
            <div className="console-inset console-budget">
              <span className="console-kicker">
                EVALUATION MANDATE BUDGET (INTEGER MINOR UNITS)
              </span>
              <strong>
                Cap:{" "}
                {formatMinorUsd(
                  result?.mandate.capMinor,
                  result?.mandate.currency,
                )}{" "}
                ({result?.mandate.capMinor ?? "1000"} minor) · Per-Tx Limit:{" "}
                {formatMinorUsd(
                  result?.mandate.perTransactionMinor,
                  result?.mandate.currency,
                )}{" "}
                ({result?.mandate.perTransactionMinor ?? "600"} minor)
              </strong>
              <p>
                Available:{" "}
                {formatMinorUsd(
                  result?.mandate.availableMinor,
                  result?.mandate.currency,
                )}{" "}
                ({result?.mandate.availableMinor ?? "0"} minor) · Reserved:{" "}
                {formatMinorUsd(
                  result?.mandate.reservedMinor,
                  result?.mandate.currency,
                )}{" "}
                ({result?.mandate.reservedMinor ?? "0"} minor) · Consumed:{" "}
                {formatMinorUsd(
                  result?.mandate.consumedMinor,
                  result?.mandate.currency,
                )}{" "}
                ({result?.mandate.consumedMinor ?? "0"} minor) · Status:{" "}
                <code>{result?.mandate.status ?? "ACTIVE"}</code>
              </p>
            </div>
            <ul className="console-checks sequential-checks">
              {(result?.authorizationDecision.checks ?? []).map((check, i) => (
                <li
                  key={check.id}
                  className="revealed"
                  style={{ animationDelay: `${i * 80}ms` }}
                >
                  <span className={check.passed ? "passed" : "failed"}>
                    <Icon name={check.passed ? "check" : "shield"} />
                  </span>
                  <strong>{check.label}</strong>
                  <small>
                    {check.passed
                      ? "POLICY PASSED"
                      : `REJECTED (${check.code ?? "POLICY_VIOLATION"})`}
                  </small>
                </li>
              ))}
            </ul>
            {result && (
              <p className="console-terms">
                <strong>Payment Execution Boundary:</strong>{" "}
                {result.executionBoundary.boundarySummary}
                <br />
                <strong>
                  Immutable Task 05J Gemini + PayPal Record (Untouched):
                </strong>{" "}
                Order{" "}
                <code>
                  {result.historicalImmutableRecords.agentCaptureOrderId}
                </code>{" "}
                · Capture{" "}
                <code>{result.historicalImmutableRecords.agentCaptureId}</code>{" "}
                ({result.historicalImmutableRecords.agentCaptureStatus}, $10.00
                authorized, $6.00 consumed, $0.00 reserved, $4.00 available).
                <br />
                <strong>
                  Immutable Task 03G US Record (Untouched):
                </strong> Order{" "}
                <code>
                  {result.historicalImmutableRecords.usCaptureOrderId}
                </code>{" "}
                · Capture{" "}
                <code>{result.historicalImmutableRecords.usCaptureId}</code> (
                {result.historicalImmutableRecords.usCaptureStatus}, $6.00
                consumed, $0.00 reserved, $4.00 available).
                <br />
                <strong>
                  Immutable Task 03C Held Record (Untouched):
                </strong>{" "}
                Order{" "}
                <code>
                  {result.historicalImmutableRecords.originalHeldOrderId}
                </code>{" "}
                ($6.00 reserved held).
              </p>
            )}
            <div
              className={
                "console-verdict " +
                (authorized
                  ? "success"
                  : rejected || noEligible
                    ? "danger"
                    : "warning")
              }
              role="status"
            >
              <span className="console-kicker">
                INDEPENDENT SERVER POLICY VERDICT
              </span>
              <strong data-testid="paypal-agent-verdict">
                {authorized
                  ? "PROPOSAL AUTHORIZED — NO PAYPAL ORDER CREATED"
                  : rejected
                    ? `PROPOSAL REJECTED (${result?.authorizationDecision.verdictCode})`
                    : noEligible
                      ? `NO ELIGIBLE PROVIDER (${result?.authorizationDecision.verdictCode})`
                      : `INFERENCE BLOCKED (${result?.authorizationDecision.verdictCode ?? "PENDING"})`}
              </strong>
              <p>{result?.authorizationDecision.summary}</p>
              <code>
                PayPal Orders Created:{" "}
                {result?.executionBoundary.paypalOrdersCreated ?? 0} · PayPal
                Captures Executed:{" "}
                {result?.executionBoundary.paypalCapturesExecuted ?? 0} · Buyer
                Approval Required: true
              </code>
            </div>
          </div>
        </div>
      </>
      <ol
        className="gemini-progress"
        aria-label="PayPal agent proposal lifecycle"
      >
        {[
          "Read Spending Mandate",
          "List Merchant Catalog",
          "Compare Price & Terms",
          "Server Policy Verdict",
          "Execution Boundary Locked (No Order)",
        ].map((name) => (
          <li key={name} className={result ? "reached" : ""}>
            {name}
          </li>
        ))}
      </ol>
    </section>
  );
}
