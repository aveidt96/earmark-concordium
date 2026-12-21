import type { Metadata } from "next";
import { PublicPayPalNavigation } from "../components/public-paypal-pages";
import { Brand } from "../components/glass";
import { ThemeProvider } from "../components/theme-provider";
import { themeBootstrap } from "../lib/theme";
import "./globals.css";
import "./norway.css";

const publicMode = process.env.NEXT_PUBLIC_DEMO_ONLY === "true";
const researchDescription =
  "Rail-agnostic AI spend-control firewall with currency-isolated mandates, allowlists, step-up approvals, and MCP support.";

export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.FLINT_WEB_ORIGIN ??
      (process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? "https://" + process.env.VERCEL_PROJECT_PRODUCTION_URL
        : "http://127.0.0.1:3000"),
  ),
  title: {
    default: "Earmark — Spending firewall for AI agents",
    template: "%s | Earmark",
  },
  applicationName: "Earmark",
  description: publicMode
    ? researchDescription
    : "Purpose-bound authorization for AI agents on Concordium x402 testnet.",
  openGraph: {
    type: "website",
    siteName: "Earmark",
    title: "Earmark — Spending firewall for AI agents",
    description: publicMode
      ? researchDescription
      : "Task-scoped spending authority for AI agents on Concordium x402 testnet.",
  },
  twitter: {
    card: "summary_large_image",
    title: "Earmark — Spending firewall for AI agents",
  },
  robots: { index: false, follow: false },
};
export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const legacy = publicMode
    ? null
    : await import("../components/legacy-web-profile");
  const WorkspaceProvider = legacy?.WorkspaceProvider;
  const Navigation = legacy?.Navigation;
  const Notices = legacy?.Notices;
  const content = (
    <>
      <a className="skip-link" href="#main">
        Skip to workspace
      </a>
      <div className="application">
        {Navigation ? <Navigation /> : <PublicPayPalNavigation />}
        <p
          className="notice workspace-mode-notice"
          data-public-demo={publicMode}
          role="status"
        >
          {publicMode ? (
            <>
              <span className="classic-label">
                Earmark · Rail-agnostic AI spend-control firewall (Concordium
                CCD &amp; Base Sepolia USDC).
              </span>
              <span className="norway-label">
                Spend-Control Firewall · Concordium CCD &amp; Base Sepolia USDC
                · MCP ready.
              </span>
            </>
          ) : (
            "Earmark · Purpose-bound agent spending on Concordium x402 testnet."
          )}
        </p>
        {Notices && <Notices />}
        {children}
        <footer className="workspace-footer">
          <Brand />
          {publicMode ? (
            <p>
              Rail-agnostic AI spend-control firewall · Concordium Testnet &amp;
              Base Sepolia.
            </p>
          ) : (
            <>
              <p>Purpose-bound payments for autonomous agents.</p>
              <span>
                Concordium x402 Testnet · Sponsored transactions.
              </span>
              <span>
                The agent chooses. The mandate constrains. Delivery settles.
              </span>
              <span>
                Legacy demonstration payments use local or testnet mock assets.
                Recorded demos use a deterministic mock agent and simulated
                providers.
              </span>
              <span>
                Legacy workspace:{" "}
                {process.env.NEXT_PUBLIC_CHAIN_ID === "10143"
                  ? "Monad Testnet"
                  : "Local Anvil"}{" "}
                · Mock USDC · Simulated services
              </span>
            </>
          )}
        </footer>
      </div>
    </>
  );
  return (
    <html lang="en" data-theme="norway" suppressHydrationWarning>
      <body>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: Static local theme bootstrap only; no user or request content is interpolated. */}
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
        <div className="ambient-scene" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </div>
        <ThemeProvider>
          {WorkspaceProvider ? (
            <WorkspaceProvider>{content}</WorkspaceProvider>
          ) : (
            content
          )}
        </ThemeProvider>
      </body>
    </html>
  );
}
