"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  connectConcordiumWallet,
  detectConnectedConcordiumAccount,
  formatCcdFromMicro,
} from "../lib/concordium-wallet";
import { shortConcordium } from "./concordium-settle";
import { Brand, Icon, Panel } from "./glass";
import { PayPalResearchConsole } from "./paypal-agent-console";
import { ThemeSelector, useTheme } from "./theme-provider";

const links = [
  ["Checkout", "/"],
  ["Mandates", "/mandates"],
  ["Policies", "/security"],
  ["Activity", "/activity"],
  ["Purchases", "/payments"],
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
            key={href}
            href={href}
            className={pathname === href ? "active" : undefined}
          >
            {preference === "norway" && <NorwayNavIcon href={href} />}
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
  txHash?: string;
  explorerUrl?: string;
  createdAt: string;
  detail?: string;
  walletAddress?: string;
}

function formatActivityTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

export function ConcordiumActivityFeed({
  concordiumAgentId,
  events,
}: {
  concordiumAgentId: string;
  events: ConcordiumActivityEvent[];
}) {
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletNote, setWalletNote] = useState("");

  useEffect(() => {
    void detectConnectedConcordiumAccount().then((acct) => {
      if (acct) setWalletAddress(acct);
    });
  }, []);

  async function handleConnectWallet() {
    setWalletBusy(true);
    setWalletNote("");
    try {
      const res = await connectConcordiumWallet();
      if (!res.installed) {
        setWalletNote("Install Concordium Wallet for Web to connect.");
        return;
      }
      if (!res.account) {
        setWalletNote("Wallet connection declined.");
        return;
      }
      setWalletAddress(res.account);
    } finally {
      setWalletBusy(false);
    }
  }

  const visibleEvents = events.filter((event) => {
    const isPersonal =
      event.type === "Funded Earmark" || event.type === "Defunded Earmark";
    if (!isPersonal) return true;
    if (!walletAddress) return false;
    return !event.walletAddress || event.walletAddress === walletAddress;
  });

  return (
    <main id="main" className="page-shell">
      <header className="page-heading">
        <div>
          <h1>Activity</h1>
          <p>
            Concordium x402 settlements, Earmark funding and defunding, and
            policy blocks.
          </p>
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "10px",
          }}
        >
          {concordiumAgentId ? (
            <span
              className="badge success"
              style={{
                background: "#fff",
                border: "1px solid #e4e6e0",
                padding: "8px 14px",
                fontSize: "13px",
              }}
            >
              <span
                className="status-dot"
                style={{ background: "#0e8f6a" }}
                aria-hidden="true"
              />
              CIS-8004 · {shortConcordium(concordiumAgentId, 10, 6)}
            </span>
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
                {shortConcordium(walletAddress, 6, 4)}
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
                </div>
                <div>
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
                  ) : (
                    <span style={{ fontSize: "12px", color: "#5b6470" }}>
                      Allowance ledger
                    </span>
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
