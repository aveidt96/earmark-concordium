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
  authenticateEvmWallet,
  isEvmWalletAddress,
  shortEvmAddress,
} from "../lib/evm-wallet";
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
  ["Firewall", "/"],
  ["Earmark AI", "/ai"],
  ["Mandates", "/mandates"],
  ["Approvals", "/#approvals"],
  ["Activity", "/activity"],
] as const;

export function PublicPayPalNavigation() {
  const pathname = usePathname();
  const { preference } = useTheme();
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [activeHash, setActiveHash] = useState("");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncHash = () => setActiveHash(window.location.hash || "");
    const handleApprovalsUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ pendingCount?: number }>).detail;
      if (typeof detail?.pendingCount === "number") {
        setPendingApprovals(Math.max(0, detail.pendingCount));
      }
    };
    syncHash();
    window.addEventListener("hashchange", syncHash);
    window.addEventListener(
      "earmark:approvals-updated",
      handleApprovalsUpdated,
    );
    return () => {
      window.removeEventListener("hashchange", syncHash);
      window.removeEventListener(
        "earmark:approvals-updated",
        handleApprovalsUpdated,
      );
    };
  }, []);

  useEffect(() => {
    if (pathname === "/") return;
    let cancelled = false;
    void fetchConcordiumBalance()
      .then((snap) => {
        if (cancelled || !snap?.authenticated) {
          if (!cancelled) setPendingApprovals(0);
          return null;
        }
        return fetch("/api/payments/approvals?status=PENDING&limit=20", {
          cache: "no-store",
          credentials: "same-origin",
        });
      })
      .then(async (res) => {
        if (cancelled || !res || !res.ok) return;
        const body = (await res.json().catch(() => null)) as {
          ok?: boolean;
          count?: number;
          approvals?: unknown[];
        } | null;
        if (!cancelled && body?.ok) {
          const next =
            typeof body.count === "number"
              ? body.count
              : Array.isArray(body.approvals)
                ? body.approvals.length
                : 0;
          setPendingApprovals(Math.max(0, next));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pathname]);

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
        {links.map(([label, href]) => {
          const isApprovals = href === "/#approvals";
          const isActive = isApprovals
            ? pathname === "/" && activeHash === "#approvals"
            : href === "/"
              ? pathname === "/" && activeHash !== "#approvals"
              : pathname === href;
          return (
            <Link
              key={label}
              href={href}
              className={isActive ? "active" : undefined}
              onClick={(event) => {
                if (isApprovals && pathname === "/") {
                  event.preventDefault();
                  window.history.replaceState(null, "", "/#approvals");
                  setActiveHash("#approvals");
                  window.dispatchEvent(
                    new CustomEvent("earmark:open-firewall-tab", {
                      detail: { tab: "approvals" },
                    }),
                  );
                } else if (href === "/" && pathname === "/") {
                  if (activeHash === "#approvals") {
                    window.history.replaceState(null, "", "/");
                    setActiveHash("");
                  }
                  window.dispatchEvent(
                    new CustomEvent("earmark:open-firewall-tab", {
                      detail: { tab: "rails" },
                    }),
                  );
                }
              }}
            >
              {preference === "norway" && <NorwayNavIcon href={href} />}
              <span>{label}</span>
              {isApprovals && pendingApprovals > 0 && (
                <span
                  aria-label={`${pendingApprovals} pending approvals`}
                  style={{
                    marginLeft: "auto",
                    fontFamily: "var(--font-mono)",
                    fontSize: "10.5px",
                    fontWeight: 600,
                    background: "#fff9ec",
                    color: "#7a4e0c",
                    border: "1px solid #e6c68a",
                    borderRadius: "999px",
                    padding: "1px 6px",
                    lineHeight: 1.4,
                  }}
                >
                  {pendingApprovals}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="nav-actions">
        <ThemeSelector />
      </div>
    </header>
  );
}

export function PublicPayPalHome({
  section = "firewall",
}: {
  section?: "firewall" | "ai";
} = {}) {
  return (
    <main id="main" className="operational-workspace public-paypal-home">
      <PayPalResearchConsole section={section} />
    </main>
  );
}

export function PublicPayPalAiPage() {
  return <PublicPayPalHome section="ai" />;
}

const statusPages = {
  mandate: [
    "Mandates",
    "Currency-isolated spending mandates govern Concordium (CCD) and Base Sepolia (USDC) execution caps.",
  ],
  payment: [
    "Policy Execution",
    "Execute policy-gated multi-rail payments from the Firewall Control Center with idempotency and allowlist enforcement.",
  ],
  activity: [
    "Activity",
    "Inspect settled transactions, blocked policy attempts, and EU AI Act Article 12 JSON audit exports on /activity.",
  ],
  policy: [
    "Policies & Guardrails",
    "Every agent payment is validated pre-sign against currency isolation, EIP-55/Base58 allowlists, mandate caps, and EU AI Act Art. 14 step-up approvals.",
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
        <Link href="/">Open Spend Control Firewall</Link>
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
      ) : href === "/#approvals" ? (
        <>
          <rect x="3" y="4" width="14" height="12" rx="2.5" />
          <path d="M7 10l2 2 4-4" />
        </>
      ) : (
        <path
          d={
            href === "/"
              ? "M10 2l7 3v5c0 4-3 7-7 8-4-1-7-4-7-8V5z"
              : href === "/ai"
                ? "M3 4h14v9H8l-4 3v-3H3z"
                : href === "/mandates"
                  ? "M4 5h12M4 10h12M4 15h8"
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
  const isEvmMode = isEvmWalletAddress(walletAddress);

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

  async function handleConnectEvmWallet() {
    setWalletBusy(true);
    setWalletNote("");
    try {
      const res = await authenticateEvmWallet();
      if (!res.authenticated || !res.account) {
        setWalletNote(res.error || "EVM wallet sign-in declined.");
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
            Multi-rail settlements (Concordium CCD &amp; Base Sepolia USDC),
            Earmark funding, and policy blocks.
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
              {isEvmMode && (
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
              )}
              <span style={{ fontFamily: "var(--font-mono)", fontSize: "12px" }}>
                {isJudgeMode
                  ? "Judge Sandbox"
                  : isEvmMode
                    ? shortEvmAddress(walletAddress)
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
            Back to firewall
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
              Connect an EVM Wallet (SIWE) or Concordium Wallet to view your
              personal vault activity.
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
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
            <button
              type="button"
              disabled={walletBusy}
              onClick={() => void handleConnectEvmWallet()}
              style={{
                background: "#0d131a",
                color: "#fff",
                border: "1px solid #0d131a",
                borderRadius: "12px",
                padding: "9px 14px",
                fontSize: "13px",
                fontWeight: 500,
                cursor: walletBusy ? "not-allowed" : "pointer",
                opacity: walletBusy ? 0.65 : 1,
                whiteSpace: "nowrap",
              }}
            >
              {walletBusy ? "Connecting…" : "Connect EVM Wallet (SIWE)"}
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
                padding: "9px 14px",
                fontSize: "13px",
                fontWeight: 500,
                cursor: walletBusy ? "not-allowed" : "pointer",
                opacity: walletBusy ? 0.65 : 1,
                whiteSpace: "nowrap",
              }}
            >
              Connect Concordium Wallet
            </button>
          </div>
        </section>
      )}

      <section className="glass" aria-label="Firewall activity ledger">
        {visibleEvents.length === 0 ? (
          <p style={{ margin: 0, color: "#5b6470" }}>
            No firewall activity recorded yet.
          </p>
        ) : (
          <div style={{ display: "grid", gap: "12px" }}>
            {visibleEvents.map((event) => {
              const isEvmUsdc = Boolean(
                event.network?.trim().toLowerCase().startsWith("eip155:"),
              );
              const formattedAmount = isEvmUsdc
                ? /^\d+$/.test(event.amountMinor)
                  ? `${(BigInt(event.amountMinor) / 1_000_000n).toString()}.${(BigInt(event.amountMinor) % 1_000_000n).toString().padStart(6, "0").slice(0, 4)} USDC`
                  : `${event.amountMinor} USDC`
                : formatCcdFromMicro(event.amountMinor);
              const microUnitLabel = isEvmUsdc ? "microUSDC" : "microCCD";
              const badgeLabel =
                event.type === "x402 Settlement" && isEvmUsdc
                  ? "USDC Settlement"
                  : event.type;
              return (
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
                    <span className={`badge ${event.tone}`}>{badgeLabel}</span>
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
                      {formattedAmount}
                    </strong>
                    <span
                      style={{
                        fontSize: "12px",
                        fontFamily: "var(--font-mono)",
                        color: "#5b6470",
                      }}
                    >
                      ({event.amountMinor} {microUnitLabel})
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
              );
            })}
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
  currency?: string;
}

function formatGroupedMicro(value: string): string {
  return value.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatAssetFromMicro(value: string, currency: string): string {
  if (currency === "CCD") return formatCcdFromMicro(value);
  if (!/^\d+$/.test(value)) return `${value} ${currency}`;
  const big = BigInt(value);
  const whole = big / 1_000_000n;
  const frac = (big % 1_000_000n).toString().padStart(6, "0").slice(0, 4);
  return `${whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${frac} ${currency}`;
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
  const [mandateCurrencies, setMandateCurrencies] = useState<
    Record<string, string>
  >({});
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

    if (!authenticatedOwnerAddress) {
      setMandateCurrencies({});
      return;
    }

    let cancelled = false;
    void fetch("/api/payments/mandates", {
      cache: "no-store",
      credentials: "same-origin",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          body: {
            ok?: boolean;
            mandates?: Array<{ id?: string; currency?: string }>;
          } | null,
        ) => {
          if (cancelled || !body?.ok || !Array.isArray(body.mandates)) return;
          const next: Record<string, string> = {};
          for (const item of body.mandates) {
            if (typeof item.id === "string" && typeof item.currency === "string") {
              next[item.id] = item.currency;
            }
          }
          setMandateCurrencies(next);
        },
      )
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [authenticatedOwnerAddress]);

  const isEvmMode = isEvmWalletAddress(walletAddress);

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

  async function handleConnectEvmWallet() {
    setWalletBusy(true);
    setWalletNote("");
    try {
      const res = await authenticateEvmWallet();
      if (!res.authenticated || !res.account) {
        setWalletNote(res.error || "EVM wallet sign-in declined.");
        return;
      }
      setWalletAddress(res.account);
      setWalletBalanceMicro(null);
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
  const primaryCurrency = primary
    ? (mandateCurrencies[primary.id] ?? primary.currency ?? "CCD")
    : "CCD";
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
            Append-only spending allowances (Concordium CCD &amp; Base Sepolia
            USDC) enforced at the PostgreSQL trigger layer.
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
                void handleConnectEvmWallet();
              }
            }}
            title={
              isJudgeMode
                ? "Click to exit Judge Sandbox"
                : walletAddress
                  ? "Click to disconnect wallet"
                  : "Connect EVM Wallet (SIWE)"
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
                {isEvmMode ? (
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
                    {walletBalanceMicro
                      ? formatCcdFromMicro(walletBalanceMicro)
                      : "Connected"}
                  </span>
                )}
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: "12px",
                    color: "#5b6470",
                  }}
                >
                  {isEvmMode
                    ? shortEvmAddress(walletAddress)
                    : `· ${shortConcordium(walletAddress, 6, 4)}`}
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
              Connect your wallet to unlock your vault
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
            Sign in with an EVM wallet (MetaMask / Rabby / Base via EIP-4361
            SIWE) or Concordium Wallet to view and manage your spending
            mandates.
          </p>
          {walletNote && (
            <p style={{ margin: 0, fontSize: "12.5px", color: "#B3261E" }}>
              {walletNote}
            </p>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
            <button
              type="button"
              disabled={walletBusy}
              onClick={() => void handleConnectEvmWallet()}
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
              {walletBusy ? "Signing in…" : "Connect EVM Wallet (SIWE)"}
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
                padding: "10px 18px",
                fontSize: "14px",
                fontWeight: 500,
                cursor: walletBusy ? "not-allowed" : "pointer",
                opacity: walletBusy ? 0.65 : 1,
              }}
            >
              Connect Concordium Wallet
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
          aria-label="Active Spending Allowance"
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
                Active Spending Allowance ({primaryCurrency})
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
                  ? `ACTIVE · ${primaryCurrency} · Trigger Protected`
                  : `CLOSED · 0 ${primaryCurrency}`}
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
                  {formatAssetFromMicro(primaryCap.toString(), primaryCurrency)}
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
                  Consumed
                </div>
                <strong
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: "16px",
                    color: "#11161c",
                  }}
                >
                  {formatAssetFromMicro(
                    primaryConsumed.toString(),
                    primaryCurrency,
                  )}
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
                  {formatAssetFromMicro(
                    primaryAvailable.toString(),
                    primaryCurrency,
                  )}
                </strong>
              </div>
            </div>
          </section>

          {priorEpochs.map((row) => {
            const rowCurrency =
              mandateCurrencies[row.id] ?? row.currency ?? "CCD";
            const rowMicroUnit =
              rowCurrency === "USDC" ? "microUSDC" : "microCCD";
            return (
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
                  {row.status === "ACTIVE"
                    ? `ACTIVE · ${rowCurrency}`
                    : row.status === "CLOSED"
                      ? "CLOSED"
                      : "SUPERSEDED"}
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
              Cap: {formatAssetFromMicro(row.capMinor, rowCurrency)} (
              {formatGroupedMicro(row.capMinor)} {rowMicroUnit}) · Consumed:{" "}
              {formatGroupedMicro(row.consumedMinor)} {rowMicroUnit}
            </p>
          </article>
            );
          })}
      </div>
      )}
    </main>
  );
}
