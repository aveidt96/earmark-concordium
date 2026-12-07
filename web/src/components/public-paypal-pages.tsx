"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { downloadArticle12AuditJson } from "../lib/audit-export";
import {
  authenticateConcordiumWallet,
  fetchConcordiumBalance,
  formatCcdFromMicro,
  logoutConcordiumSession,
} from "../lib/concordium-wallet";
import {
  ConcordiumAgentBadge,
  ConcordiumPolicyReceiptStrip,
  shortConcordium,
  type ConcordiumRailsStatus,
} from "./concordium-settle";
import { Brand, Icon, Panel } from "./glass";
import { PayPalResearchConsole } from "./paypal-agent-console";
import { ThemeSelector, useTheme } from "./theme-provider";

const links = [
  ["Checkout", "/"],
  ["Mandates", "/mandates"],
  ["Policies", "/"],
  ["Activity", "/activity"],
] as const;

export function PublicPayPalNavigation() {
  const pathname = usePathname();
  const { preference } = useTheme();
  return (
    <header className="floating-nav">
      <Link href="/" aria-label="Earmark home">
        {preference === "norway" ? (
          <span className="norway-brand">
            <Brand compact priority imageSizes="32px" />
            Earmark
          </span>
        ) : (
          <Brand priority />
        )}
      </Link>
      <nav className="nav-links" aria-label="Main navigation">
        {links.map(([label, href]) => (
          <Link
            key={label}
            href={href}
            className={
              label !== "Policies" && pathname === href ? "active" : undefined
            }
          >
            {preference === "norway" && (
              <NorwayNavIcon href={label === "Policies" ? "/security" : href} />
            )}
            {label}
          </Link>
        ))}
      </nav>
      <div className="nav-actions">
        <ThemeSelector />
      </div>
    </header>
  );
}

export function PublicPayPalHome() {
  return (
    <main id="main" className="operational-workspace public-paypal-home">
      <PayPalResearchConsole />
    </main>
  );
}

const statusPages = {
  mandate: [
    "Mandates",
    "Your research budget compares offers. It does not authorize spending.",
  ],
  payment: [
    "Purchases",
    "Payment execution is disabled. Any purchase takes place on the official merchant site.",
  ],
  activity: [
    "Activity",
    "Research and manual checkout selections stay in this session. They do not create payment records.",
  ],
  policy: [
    "Policies",
    "Each offer is checked against source evidence and your research budget. Discovered merchants cannot be paid through Earmark.",
  ],
} as const;

export function PublicPayPalStatusPage({
  view,
}: {
  view: keyof typeof statusPages;
}) {
  const [title, description] = statusPages[view];
  return (
    <main id="main" className="page-shell">
      <div className="page-heading">
        <div>
          <h1>{title}</h1>
        </div>
      </div>
      <Panel>
        <p>{description}</p>
        <Link href="/">Back to merchant research</Link>
      </Panel>
    </main>
  );
}

export function NorwayNavIcon({ href }: { href: string }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {href === "/activity" ? (
        <>
          <circle cx="10" cy="10" r="7" />
          <path d="M10 6v4l3 2" />
        </>
      ) : (
        <path
          d={
            href === "/"
              ? "M3 4h14v9H8l-4 3v-3H3z"
              : href === "/mandates"
                ? "M10 2l6 2v5c0 4-3 7-6 9-3-2-6-5-6-9V4z"
                : href === "/security"
                  ? "M4 5h12M4 10h12M4 15h8"
                  : "M3 4h14v13H3zM6 8h8M6 12h5"
          }
        />
      )}
    </svg>
  );
}

export interface ConcordiumActivityEvent {
  id: string;
  type: "x402 Settlement" | "Funded Earmark" | "Defunded Earmark" | "Blocked";
  tone: "success" | "info" | "warning" | "danger";
  amountMinor: string;
  concordiumAgentId: string;
  mandateId?: string;
  capMinor?: string;
  consumedMinor?: string;
  merchantId?: string;
  network?: string;
  toolId?: string;
  category?: string;
  requestId?: string;
  policyVersion?: string;
  decisionSummary?: string;
  toolSummary?: string;
  errorCode?: string;
  txHash?: string;
  explorerUrl?: string;
  createdAt: string;
  detail?: string;
  walletAddress?: string;
}

const NETWORK_LABELS: Record<string, string> = {
  "concordium-testnet": "Concordium Testnet",
  "eip155:1": "Ethereum",
  "eip155:10": "Optimism",
  "eip155:137": "Polygon",
  "eip155:8453": "Base",
  "eip155:84532": "Base Sepolia",
  "eip155:10143": "Monad Testnet",
  "eip155:42161": "Arbitrum",
  "eip155:421614": "Arbitrum Sepolia",
  "eip155:11155111": "Ethereum Sepolia",
};

function formatNetworkLabel(network?: string | null): string {
  if (!network) return "Concordium Testnet";
  const normalized = network.trim().toLowerCase();
  if (
    !normalized ||
    normalized === "concordium-testnet" ||
    normalized.startsWith("concordium:") ||
    normalized === "ccd:4221332d34e1694168c2a0c0b3fd0f27" ||
    normalized.startsWith("ccd:")
  ) {
    if (normalized === "ccd:9dd9ca4d19e9393877d2c44b70f89acb") {
      return "Concordium Mainnet";
    }
    return "Concordium Testnet";
  }
  return NETWORK_LABELS[normalized] ?? network;
}

function formatActivityTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

function JudgeSandboxBanner({
  busy,
  onExit,
}: {
  busy: boolean;
  onExit: () => void;
}) {
  return (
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
        marginBottom: "16px",
        fontSize: "13px",
        color: "#11161c",
      }}
    >
      <span>
        <strong>Judge Sandbox Mode</strong> · Pre-funded with 50% of Testnet
        pool (Fund/Defund disabled)
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={onExit}
        style={{
          background: "#fff",
          border: "1px solid #d5d8d0",
          borderRadius: "10px",
          padding: "5px 11px",
          fontSize: "12.5px",
          fontWeight: 500,
          color: "#11161c",
          cursor: busy ? "not-allowed" : "pointer",
          whiteSpace: "nowrap",
        }}
      >
        Exit Sandbox
      </button>
    </div>
  );
}

export function ConcordiumActivityFeed({
  concordiumAgentId,
  agentAddress,
  rails,
  authenticatedOwnerAddress,
  events,
}: {
  concordiumAgentId: string;
  agentAddress?: string | undefined;
  rails?: ConcordiumRailsStatus | undefined;
  authenticatedOwnerAddress: string | null;
  events: ConcordiumActivityEvent[];
}) {
  const router = useRouter();
  const [walletAddress, setWalletAddress] = useState<string | null>(
    authenticatedOwnerAddress,
  );
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletNote, setWalletNote] = useState("");
  const isJudgeMode = walletAddress === "judge-sandbox";

  useEffect(() => {
    setWalletAddress(authenticatedOwnerAddress);
  }, [authenticatedOwnerAddress]);

  async function handleConnectWallet() {
    setWalletBusy(true);
    setWalletNote("");
    try {
      const res = await authenticateConcordiumWallet();
      if (!res.installed) {
        setWalletNote("Install Concordium Wallet for Web to connect.");
        return;
      }
      if (!res.authenticated || !res.account) {
        setWalletNote(res.error || "Wallet sign-in declined.");
        return;
      }
      setWalletAddress(res.account);
      router.refresh();
    } finally {
      setWalletBusy(false);
    }
  }

  async function handleExitSandbox() {
    setWalletBusy(true);
    try {
      await logoutConcordiumSession();
      setWalletAddress(null);
      router.push("/");
      router.refresh();
    } finally {
      setWalletBusy(false);
    }
  }

  const visibleEvents = events.filter((event) => {
    const isPersonal =
      event.type === "Funded Earmark" || event.type === "Defunded Earmark";
    if (!isPersonal) return true;
    if (!walletAddress) return false;
    return event.walletAddress === walletAddress;
  });

  return (
    <main id="main" className="page-shell">
      {isJudgeMode && (
        <JudgeSandboxBanner
          busy={walletBusy}
          onExit={() => void handleExitSandbox()}
        />
      )}
      <header className="page-heading">
        <div>
          <h1>Activity</h1>
          <p>
            Concordium x402 settlements, Earmark funding and defunding, and
            policy blocks.
          </p>
        </div>
        <div
          className="concordium-header-actions concordium-activity-actions"
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "10px",
          }}
        >
          {concordiumAgentId ? (
            <ConcordiumAgentBadge
              concordiumAgentId={concordiumAgentId}
              agentAddress={agentAddress}
              rails={rails}
              compactLabel
            />
          ) : null}
          {walletAddress ? (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                background: "#fff",
                border: "1px solid #e4e6e0",
                borderRadius: "999px",
                padding: "8px 14px",
                fontSize: "13px",
                fontWeight: 500,
                color: "#11161c",
              }}
            >
              <Icon name="wallet" />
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
              <span style={{ fontFamily: "var(--font-mono)", fontSize: "12px" }}>
                {isJudgeMode
                  ? "Judge Sandbox"
                  : shortConcordium(walletAddress, 6, 4)}
              </span>
            </span>
          ) : null}
          <Link
            href="/"
            style={{
              background: "#fff",
              border: "1px solid #e4e6e0",
              borderRadius: "999px",
              padding: "8px 14px",
              fontSize: "13.5px",
              fontWeight: 500,
              color: "#11161c",
              textDecoration: "none",
            }}
          >
            Back to checkout
          </Link>
        </div>
      </header>

      {!walletAddress && (
        <section
          aria-label="Wallet privacy notice"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "12px 16px",
            background: "#f3f4f1",
            border: "1px solid #e4e6e0",
            borderRadius: "16px",
            padding: "14px 18px",
            marginBottom: "16px",
          }}
        >
          <div style={{ minWidth: 0 }}>
            <p style={{ margin: 0, fontSize: "14px", color: "#11161c" }}>
              Connect your Concordium Wallet to view personal Earmark funding
              and defunding history.
            </p>
            {walletNote && (
              <p
                style={{
                  margin: "4px 0 0",
                  fontSize: "12px",
                  color: "#5b6470",
                }}
              >
                {walletNote}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={walletBusy}
            onClick={() => void handleConnectWallet()}
            style={{
              background: "#0d131a",
              color: "#fff",
              border: "1px solid #0d131a",
              borderRadius: "12px",
              padding: "9px 16px",
              fontSize: "13.5px",
              fontWeight: 500,
              cursor: walletBusy ? "not-allowed" : "pointer",
              opacity: walletBusy ? 0.65 : 1,
              whiteSpace: "nowrap",
            }}
          >
            {walletBusy ? "Connecting…" : "Connect Wallet"}
          </button>
        </section>
      )}

      <section className="glass" aria-label="Concordium activity ledger">
        {visibleEvents.length === 0 ? (
          <p style={{ margin: 0, color: "#5b6470" }}>
            No Concordium activity recorded yet.
          </p>
        ) : (
          <div style={{ display: "grid", gap: "12px" }}>
            {visibleEvents.map((event) => (
              <article
                key={event.id}
                className="concordium-activity-row"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "12px 18px",
                  padding: "14px 16px",
                  borderRadius: "14px",
                  border: "1px solid #e4e6e0",
                  background: "#f9f9f7",
                }}
              >
                <div style={{ display: "grid", gap: "6px", minWidth: 0 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "8px",
                    }}
                  >
                    <span className={`badge ${event.tone}`}>{event.type}</span>
                    <strong
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "14.5px",
                        color: "#11161c",
                      }}
                    >
                      {event.type === "Funded Earmark"
                        ? "+"
                        : event.type === "Defunded Earmark" ||
                            event.type === "x402 Settlement"
                          ? "-"
                          : ""}
                      {formatCcdFromMicro(event.amountMinor)}
                    </strong>
                    <span
                      style={{
                        fontSize: "12px",
                        fontFamily: "var(--font-mono)",
                        color: "#5b6470",
                      }}
                    >
                      ({event.amountMinor} microCCD)
                    </span>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "10px",
                      fontSize: "12.5px",
                      color: "#5b6470",
                    }}
                  >
                    <span>{formatActivityTimestamp(event.createdAt)}</span>
                    {event.concordiumAgentId ? (
                      <span>
                        Agent:{" "}
                        <code className="hash">
                          {shortConcordium(event.concordiumAgentId, 12, 8)}
                        </code>
                      </span>
                    ) : null}
                    {event.detail ? <span>{event.detail}</span> : null}
                  </div>
                  {(event.type === "x402 Settlement" ||
                    event.type === "Blocked") && (
                    <ConcordiumPolicyReceiptStrip
                      settled={event.type === "x402 Settlement"}
                      merchantId={event.merchantId}
                      errorCode={event.errorCode}
                    />
                  )}
                </div>
                <div
                  className="concordium-activity-proof"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  {event.category ? (
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        borderRadius: "999px",
                        padding: "3px 9px",
                        fontSize: "11.5px",
                        fontFamily: "var(--font-mono)",
                        background: "#eef4fb",
                        border: "1px solid #d5e2f2",
                        color: "#1c4a82",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {event.category}
                    </span>
                  ) : null}
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      borderRadius: "999px",
                      padding: "3px 9px",
                      fontSize: "11.5px",
                      fontFamily: "var(--font-mono)",
                      background: "#fff",
                      border: "1px solid #e4e6e0",
                      color: "#5b6470",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {formatNetworkLabel(event.network)}
                  </span>
                  {event.explorerUrl && event.txHash ? (
                    <a
                      href={event.explorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hash"
                      style={{ fontSize: "13px", fontWeight: 500 }}
                    >
                      Tx {shortConcordium(event.txHash, 8, 6)} ↗
                    </a>
                  ) : event.type === "Blocked" ? (
                    <span style={{ fontSize: "12px", color: "#9c2f24" }}>
                      {event.errorCode ?? "Policy blocked"}
                    </span>
                  ) : (
                    <span style={{ fontSize: "12px", color: "#5b6470" }}>
                      Allowance ledger
                    </span>
                  )}
                  {(event.type === "x402 Settlement" ||
                    (event.type === "Blocked" &&
                      (Boolean(event.toolId) ||
                        Boolean(event.category) ||
                        Boolean(event.errorCode)))) && (
                    <button
                      type="button"
                      onClick={() =>
                        downloadArticle12AuditJson({
                          id: event.id,
                          ...(event.requestId
                            ? { requestId: event.requestId }
                            : {}),
                          ...(event.policyVersion
                            ? { policyVersion: event.policyVersion }
                            : {}),
                          mandateId: event.mandateId,
                          cis8004AgentId: event.concordiumAgentId,
                          agentAddress,
                          network: event.network,
                          merchantId: event.merchantId,
                          amountMinor: event.amountMinor,
                          consumedMinor: event.consumedMinor,
                          capMinor: event.capMinor,
                          ...(event.txHash ? { txHash: event.txHash } : {}),
                          ...(event.explorerUrl
                            ? { explorerUrl: event.explorerUrl }
                            : {}),
                          timestamp: event.createdAt,
                          ...(event.toolId ? { toolId: event.toolId } : {}),
                          ...(event.category
                            ? { category: event.category }
                            : {}),
                          decision:
                            event.type === "Blocked" ? "BLOCKED" : "PASS",
                          ...(event.errorCode
                            ? { reason: event.errorCode }
                            : {}),
                          ...(event.decisionSummary
                            ? { decisionSummary: event.decisionSummary }
                            : {}),
                          ...(event.toolSummary
                            ? { toolSummary: event.toolSummary }
                            : {}),
                        })
                      }
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        borderRadius: "999px",
                        padding: "4px 10px",
                        fontSize: "11.5px",
                        fontWeight: 500,
                        background: "#fff",
                        border: "1px solid #d5d8d0",
                        color: "#11161c",
                        cursor: "pointer",
                        whiteSpace: "nowrap",
                      }}
                    >
                      Download Audit Log (JSON)
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}

export interface ConcordiumMandateRow {
  id: string;
  capMinor: string;
  consumedMinor: string;
  status: string;
  createdAt: string;
}

function formatGroupedMicro(value: string): string {
  return value.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function ConcordiumMandatesView({
  concordiumAgentId,
  agentAddress,
  rails,
  authenticatedOwnerAddress,
  mandates,
}: {
  concordiumAgentId: string;
  agentAddress: string;
  rails?: ConcordiumRailsStatus | undefined;
  authenticatedOwnerAddress: string | null;
  mandates: ConcordiumMandateRow[];
}) {
  const router = useRouter();
  const [walletAddress, setWalletAddress] = useState<string | null>(
    authenticatedOwnerAddress,
  );
  const [walletBalanceMicro, setWalletBalanceMicro] = useState<string | null>(
    null,
  );
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletNote, setWalletNote] = useState("");
  const isJudgeMode = walletAddress === "judge-sandbox";

  useEffect(() => {
    setWalletAddress(authenticatedOwnerAddress);
    if (authenticatedOwnerAddress && authenticatedOwnerAddress !== "judge-sandbox") {
      void fetchConcordiumBalance().then((snap) => {
        if (snap?.userBalanceMicroCcd) {
          setWalletBalanceMicro(snap.userBalanceMicroCcd);
        }
      });
    } else {
      setWalletBalanceMicro(null);
    }
  }, [authenticatedOwnerAddress]);

  async function handleConnectWallet() {
    setWalletBusy(true);
    setWalletNote("");
    try {
      const res = await authenticateConcordiumWallet();
      if (!res.installed) {
        setWalletNote("Install Concordium Wallet for Web to connect.");
        return;
      }
      if (!res.authenticated || !res.account) {
        setWalletNote(res.error || "Wallet sign-in declined.");
        return;
      }
      setWalletAddress(res.account);
      const snap = await fetchConcordiumBalance();
      if (snap?.userBalanceMicroCcd) {
        setWalletBalanceMicro(snap.userBalanceMicroCcd);
      }
      router.refresh();
    } finally {
      setWalletBusy(false);
    }
  }

  async function handleDisconnectWallet() {
    const exitingSandbox = isJudgeMode;
    setWalletBusy(true);
    try {
      await logoutConcordiumSession();
      setWalletAddress(null);
      setWalletBalanceMicro(null);
      setWalletNote("");
      if (exitingSandbox) {
        router.push("/");
      }
      router.refresh();
    } finally {
      setWalletBusy(false);
    }
  }

  const primary = mandates[0] ?? null;
  const priorEpochs = mandates.slice(1);
  const primaryCap = primary ? BigInt(primary.capMinor) : 0n;
  const primaryConsumed = primary ? BigInt(primary.consumedMinor) : 0n;
  const primaryClosed = !primary || primary.status === "CLOSED";
  const primaryAvailable = primaryClosed
    ? 0n
    : primaryCap > primaryConsumed
      ? primaryCap - primaryConsumed
      : 0n;
  const remainingPct =
    primaryClosed || primaryCap <= 0n
      ? 0
      : Number((primaryAvailable * 10000n) / primaryCap) / 100;

  return (
    <main id="main" className="page-shell">
      {isJudgeMode && (
        <JudgeSandboxBanner
          busy={walletBusy}
          onExit={() => void handleDisconnectWallet()}
        />
      )}
      <header
        className="page-heading"
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: "16px",
        }}
      >
        <div style={{ minWidth: 0 }}>
          <h1>Mandates</h1>
          <p>
            Append-only spending allowances enforced at the PostgreSQL trigger
            layer.
          </p>
        </div>
        <div
          className="concordium-header-actions concordium-mandates-actions"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: "8px",
          }}
        >
          <ConcordiumAgentBadge
            concordiumAgentId={concordiumAgentId}
            agentAddress={agentAddress}
            rails={rails}
          />
          <button
            type="button"
            disabled={walletBusy}
            onClick={() => {
              if (walletAddress) {
                void handleDisconnectWallet();
              } else {
                void handleConnectWallet();
              }
            }}
            title={
              isJudgeMode
                ? "Click to exit Judge Sandbox"
                : walletAddress
                  ? "Click to disconnect wallet"
                  : "Connect Concordium Wallet"
            }
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "8px",
              background: "#fff",
              border: "1px solid #e4e6e0",
              borderRadius: "999px",
              padding: "8px 14px",
              fontSize: "13px",
              fontWeight: 500,
              color: "#11161c",
              cursor: walletBusy ? "not-allowed" : "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {isJudgeMode ? (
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
                <span>
                  {walletBalanceMicro
                    ? formatCcdFromMicro(walletBalanceMicro)
                    : "Connected"}
                </span>
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: "12px",
                    color: "#5b6470",
                  }}
                >
                  · {shortConcordium(walletAddress, 6, 4)}
                </span>
              </>
            ) : (
              <>
                <Icon name="wallet" />
                <span>{walletBusy ? "Signing in…" : "Connect Wallet"}</span>
              </>
            )}
          </button>
        </div>
      </header>

      {!walletAddress ? (
        <section
          aria-label="Wallet locked"
          style={{
            background: "#fff",
            border: "1px solid #e4e6e0",
            borderRadius: "20px",
            padding: "28px 24px",
            display: "grid",
            gap: "12px",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "10px",
            }}
          >
            <h2 style={{ margin: 0, fontSize: "18px", color: "#11161c" }}>
              Connect Concordium Wallet to unlock your vault
            </h2>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                borderRadius: "999px",
                padding: "5px 12px",
                fontSize: "12px",
                fontWeight: 600,
                background: "#f3f4f1",
                color: "#5b6470",
              }}
            >
              Wallet Locked
            </span>
          </div>
          <p style={{ margin: 0, fontSize: "14px", color: "#5b6470" }}>
            Connect and sign with your Concordium Wallet to view or manage your
            personal spending mandate and Earmark balance.
          </p>
          {walletNote && (
            <p style={{ margin: 0, fontSize: "12.5px", color: "#B3261E" }}>
              {walletNote}
            </p>
          )}
          <div>
            <button
              type="button"
              disabled={walletBusy}
              onClick={() => void handleConnectWallet()}
              style={{
                background: "#0d131a",
                color: "#fff",
                border: "1px solid #0d131a",
                borderRadius: "12px",
                padding: "10px 18px",
                fontSize: "14px",
                fontWeight: 500,
                cursor: walletBusy ? "not-allowed" : "pointer",
                opacity: walletBusy ? 0.65 : 1,
              }}
            >
              {walletBusy ? "Signing in…" : "Connect Wallet"}
            </button>
          </div>
        </section>
      ) : (
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr)",
          gap: "16px",
        }}
      >
        <section
          aria-label="Active Concordium x402 Allowance"
          style={{
            background: "#fff",
            border: "1px solid #e4e6e0",
            borderRadius: "20px",
            padding: "22px 24px",
          }}
        >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "10px",
              }}
            >
              <h2 style={{ margin: 0, fontSize: "18px", color: "#11161c" }}>
                Active Concordium x402 Allowance
              </h2>
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  borderRadius: "999px",
                  padding: "5px 12px",
                  fontSize: "12px",
                  fontWeight: 600,
                  background:
                    !primaryClosed && primaryAvailable > 0n
                      ? "#DDF3EA"
                      : "#f3f4f1",
                  color:
                    !primaryClosed && primaryAvailable > 0n
                      ? "#0B6B4F"
                      : "#5b6470",
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: "7px",
                    height: "7px",
                    borderRadius: "999px",
                    background:
                      !primaryClosed && primaryAvailable > 0n
                        ? "#0e8f6a"
                        : "#9aa3af",
                    display: "inline-block",
                  }}
                />
                {!primaryClosed && primaryAvailable > 0n
                  ? "ACTIVE · Trigger Protected"
                  : "CLOSED · 0 CCD"}
              </span>
            </div>

            <p
              className="concordium-mandate-subline"
              style={{
                margin: "8px 0 18px",
                fontFamily: "var(--font-mono)",
                fontSize: "12.5px",
                color: "#5b6470",
              }}
            >
              Agent:{" "}
              {concordiumAgentId
                ? shortConcordium(concordiumAgentId, 10, 6)
                : "Not configured"}{" "}
              · Account:{" "}
              {agentAddress
                ? shortConcordium(agentAddress, 6, 4)
                : "Not configured"}
            </p>

            <div
              role="progressbar"
              aria-label="Remaining Earmark allowance"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(remainingPct)}
              style={{
                height: "10px",
                borderRadius: "999px",
                background: "#EEF0EA",
                overflow: "hidden",
                marginBottom: "18px",
              }}
            >
              <div
                style={{
                  width: `${Math.max(0, Math.min(100, remainingPct))}%`,
                  height: "100%",
                  borderRadius: "999px",
                  background: "#0D131A",
                }}
              />
            </div>

            <div
              className="concordium-mandates-stats"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                gap: "12px",
              }}
            >
              <div>
                <div
                  style={{
                    fontSize: "12.5px",
                    color: "#5b6470",
                    marginBottom: "4px",
                  }}
                >
                  Allotted Cap
                </div>
                <strong
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: "16px",
                    color: "#11161c",
                  }}
                >
                  {formatCcdFromMicro(primaryCap.toString())}
                </strong>
              </div>
              <div>
                <div
                  style={{
                    fontSize: "12.5px",
                    color: "#5b6470",
                    marginBottom: "4px",
                  }}
                >
                  Consumed (x402)
                </div>
                <strong
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: "16px",
                    color: "#11161c",
                  }}
                >
                  {formatCcdFromMicro(primaryConsumed.toString())}
                </strong>
              </div>
              <div>
                <div
                  style={{
                    fontSize: "12.5px",
                    color: "#5b6470",
                    marginBottom: "4px",
                  }}
                >
                  Available Earmark
                </div>
                <strong
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: "16px",
                    color: "#0B6B4F",
                  }}
                >
                  {formatCcdFromMicro(primaryAvailable.toString())}
                </strong>
              </div>
            </div>
          </section>

          {priorEpochs.map((row) => (
            <article
              key={row.id}
              style={{
                background: "#fff",
                border: "1px solid #e4e6e0",
                borderRadius: "18px",
                padding: "18px 22px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "10px",
                }}
              >
                <h3
                  style={{
                    margin: 0,
                    fontSize: "15.5px",
                    fontWeight: 600,
                    color: "#11161c",
                  }}
                >
                  Prior Epoch Mandate (#{shortConcordium(row.id, 8, 4)})
                </h3>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    borderRadius: "999px",
                    padding: "4px 10px",
                    fontSize: "11px",
                    fontWeight: 600,
                    letterSpacing: "0.04em",
                    fontFamily: "var(--font-mono)",
                    background: "#f3f4f1",
                    color: "#5b6470",
                  }}
                >
                  {row.status === "CLOSED" ? "CLOSED" : "SUPERSEDED"}
                </span>
              </div>
            <p
              className="concordium-mandate-subline"
              style={{
                margin: "8px 0 0",
                fontFamily: "var(--font-mono)",
                fontSize: "12.5px",
                color: "#5b6470",
              }}
            >
              Cap: {formatCcdFromMicro(row.capMinor)} (
              {formatGroupedMicro(row.capMinor)} microCCD) · Consumed:{" "}
              {formatGroupedMicro(row.consumedMinor)} microCCD
            </p>
          </article>
        ))}
      </div>
      )}
    </main>
  );
}
