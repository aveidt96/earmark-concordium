# Earmark (Concordium x402)

Autonomous AI commerce agent with two-tier wallet custody, `CIS-8004` on-chain agent verification, append-only PostgreSQL spending mandates, sponsored `@x402/concordium` settlement, a self-hosted multichain `x402` router, and one-click EU AI Act Article 12 JSON audit exports.

- **One-Click Judge Sandbox:** [https://earmark-concordium.vercel.app/judge](https://earmark-concordium.vercel.app/judge) (pre-funded with 50% of the live Testnet pool, zero wallet setup required)
- **Live Application:** [https://earmark-concordium.vercel.app](https://earmark-concordium.vercel.app)
- **Live Activity & Audit Trail:** [https://earmark-concordium.vercel.app/activity](https://earmark-concordium.vercel.app/activity)
- **Video Demo (YouTube):** [https://www.youtube.com/watch?v=XXlPFWsTeeo](https://www.youtube.com/watch?v=XXlPFWsTeeo)
- **Source Repository:** [https://github.com/aveidt96/earmark-concordium](https://github.com/aveidt96/earmark-concordium) (branch: `main`)
- **Primary Rail:** Concordium Testnet (`ccd:4221332d34e1694168c2a0c0b3fd0f27`, `CIS-8004` + `@x402/concordium`) with optional EVM `x402` (`eip155:*`) rail

---

## 60-Second Judge Walkthrough

1. **Enter the pre-funded sandbox:** Open [`/judge`](https://earmark-concordium.vercel.app/judge). Earmark mints an `HttpOnly` sandbox session backed by an active Neon mandate capped at 50% of the live Concordium Testnet agent pool (`Fund`/`Defund` locked so the pool cannot be drained).
2. **Verify agent identity and active rails:** Click the top-bar `CIS-8004` badge to inspect the verified Concordium agent identifier, live `ccdexplorer.io/testnet` account link, and server-side **Payment Rails** status (`Concordium Testnet · Primary`, `EVM x402 (eip155:*) · Active` or `Standby`).
3. **Run a multi-tool `x402` chain in one click:** In the console drawer (**Available x402 Tools (4)**), click **Run Due Diligence Chain (3 live tools · 0.30 CCD)**. Earmark executes three sequential `HTTP 402` tool calls, enforcing Neon spending policy before every signature, settling on Concordium Testnet with `0 CCD` user gas, and streaming back live DeFiLlama, Base RPC, and Concordium Wallet Proxy responses while decrementing the remaining mandate balance step-by-step.
4. **Verify deterministic cap blocking (optional):** Expand **Available x402 Tools (4)** and click **Test 4-Tool Cap Block (0.65 CCD)** on a tighter mandate to watch the high-cost `risk-simulation` (`0.35 CCD`) step halt before signing with `CONCORDIUM_X402_BLOCKED` logged in the audit trail.
5. **Inspect on-chain finality and compliance export:** Click any `Tx ... ↗` link to open the finalized transaction on `ccdexplorer.io/testnet`, click **Download Audit Log (JSON)** to export an EU AI Act Article 12 (`eu-ai-act-article-12-audit-v1`) record, and open [`/activity`](https://earmark-concordium.vercel.app/activity) to review category badges, network badges, settled receipts, and policy-blocked entries.

---

## Why Earmark Stands Out

- **Probabilistic AI separated from deterministic money:** Google Gemini handles tool selection and offer discovery, while PostgreSQL triggers (`protect_mandate`, `protect_attempt`, `check_ledger`, `audit_append_only`) enforce spending caps, merchant allowlists, and append-only auditability before any `x402` payload is signed.
- **Zero-trust two-tier custody:** Personal Concordium Wallets never hand signing keys to the agent. Users fund a scoped **Earmark Balance** in CCD (`1 CCD = 1,000,000 microCCD`) and can sweep unspent funds back at any time via **Defund Earmark**.
- **Protocol-level agent identity (`CIS-8004`):** The agent is anchored on Concordium's `CIS-8004` registry using Concordium's zero-knowledge identity layer, letting merchants verify accountability without exposing personal KYC data.
- **Self-hosted multichain `x402` router:** `web/src/lib/x402-router.ts` defaults to Concordium Testnet (`ccd:4221332d34e1694168c2a0c0b3fd0f27`) with facilitator-sponsored gas (`0 CCD` user gas) and supports optional EVM `eip155:*` settlement via `@x402/evm` when `EVM_AGENT_PRIVATE_KEY` is configured on the server.
- **EU AI Act Article 12 auditability out of the box:** Every settled or policy-blocked `x402` call exports a structured `eu-ai-act-article-12-audit-v1` JSON bundle containing CIS-8004 identity, immutable mandate snapshot, decision trace, policy checks, and live explorer links with zero secret exposure.

---

## Live Multi-Category x402 Tool Catalog

All four tools are served via `/api/merchant/tools/[toolId]`, issue canonical Concordium Testnet `HTTP 402` challenges (`ccd:4221332d34e1694168c2a0c0b3fd0f27`), and fetch keyless live public data with a 4-second `AbortSignal.timeout` and structured fallback so upstream rate limits never trigger HTTP 500 errors. The original `/api/merchant/mock-402` endpoint remains intact for backwards compatibility.

| Tool ID | Name | Category | Price (CCD) | Price (microCCD) | Live Data Source | Purpose |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `market-pulse` | Market Pulse | `market-data` | `0.05 CCD` | `50000` | DeFiLlama (`/v2/chains`, `/tvl/aave`) | Live aggregate DeFi and protocol TVL metrics |
| `contract-audit` | Contract Audit | `security` | `0.10 CCD` | `100000` | Base Public RPC (`eth_getCode`, EIP-1967 slot) | On-chain bytecode size, proxy/EOA check, and deterministic risk flags |
| `entity-kyb` | Entity KYB | `compliance` | `0.15 CCD` | `150000` | Concordium Wallet Proxy (`/v1/accBalance`) | Live Concordium Testnet account state and CIS-8004 counterparty verification |
| `risk-simulation` | Risk Simulation | `compute` | `0.35 CCD` | `350000` | DeFiLlama TVL + `coins.llama.fi` prices | Downside liquidity shock stress score (intentionally priced so 4-tool chains at `0.65 CCD` trigger deterministic cap blocks on tighter mandates) |

Sequential execution is orchestrated by `POST /api/concordium/chain`, which plans ordered tool calls via Gemini function calling (`select_x402_tools` with a deterministic prompt-parser fallback), re-checks the active Neon mandate before every payment, decrements the balance step-by-step, and halts cleanly on cap or category violations.

---

## Path to Mainnet Production

Earmark runs live on Concordium Testnet today. Moving to Mainnet production follows a clear, incremental hardening path:

1. **Mainnet network and registry switch:** Point `@x402/concordium` to Concordium Mainnet (`ccd:9dd9ca4d19e9393877d2c44b70f89acb`), register the production `CIS-8004` agent identity, and update `CONCORDIUM_EXPLORER_BASE` to `https://ccdexplorer.io/mainnet`.
2. **HSM / KMS key custody:** Replace raw server environment signing keys (`CONCORDIUM_AGENT_PRIVATE_KEY`, `CONCORDIUM_SPONSOR_PRIVATE_KEY`, optional `EVM_AGENT_PRIVATE_KEY`) with cloud KMS/HSM signers and per-epoch sponsor gas ceilings.
3. **Production Neon cluster and roles:** Provision a dedicated production Neon PostgreSQL cluster with least-privilege DB roles so the application role can only append mandates, attempts, and audit entries while trigger functions (`protect_mandate`, `protect_attempt`, `check_ledger`, `audit_append_only`) remain owner-locked.
4. **Expanded policy rules and merchant onboarding:** Enable per-mandate category allowlists, velocity/rate limits, signed merchant manifests, and webhook reconciliation for external third-party `x402` API providers.
5. **Multichain production activation:** Enable the optional `@x402/evm` rail (`eip155:8453` Base, `eip155:42161` Arbitrum, etc.) alongside Concordium Mainnet for cross-ecosystem merchant coverage under the same Neon policy boundary.

---

## Core Architecture & Features

### 1. Two-Tier Custody (`Main Wallet` <-> `Earmark Balance`)
- **Client-Side Main Wallet Isolation:** Connects to the Concordium Wallet browser extension purely on the client side to display personal CCD holdings without exposing main wallet signing keys to backend agent execution.
- **Bidirectional Allowance Controls:** Users allot spending power via **Fund Earmark** (`10 CCD`, `100 CCD`, or custom CCD amounts) and sweep unspent funds back to their personal wallet anytime via **Defund Earmark** (including a one-click **Max** sweep).

### 2. Protocol-Level Agent Accountability (`CIS-8004`)
- Earmark is registered in Concordium's On-Chain Agent Registry (`CIS-8004`), anchoring the agent to a real-world identity verified at the protocol layer via Concordium's zero-knowledge identity framework.
- Merchants and `x402` facilitators verify active agent status (`Verified by Concordium (CIS-8004)`) without accessing underlying personal KYC data.

### 3. Append-Only Spending Mandates (Neon PostgreSQL Triggers)
- Spending ceilings are enforced at the database layer in `earmark_paypal.mandates` via triggers in `database/paypal/001_sandbox.sql`:
  - `protect_mandate()` blocks any in-place `UPDATE` modifying `cap_minor` or `per_transaction_minor` (`MANDATE_POLICY_IMMUTABLE`).
  - `protect_attempt()` prevents invalid attempt transitions or amounts exceeding `per_transaction_minor`.
  - `check_ledger()` reconciles `reserved_minor` and `consumed_minor` against recorded payment attempts.
  - `audit_append_only()` prevents mutation or deletion of audit rows.
- Funding or defunding appends a new `ACTIVE` mandate row carrying forward the verified microCCD balance delta, creating a tamper-evident epoch history on `/mandates`.

### 4. Self-Hosted Multichain x402 Router & Sponsored Settlement
- Before signing any `x402` challenge, Earmark evaluates four live policy checks on Checkout (`/`):
  1. `CIS-8004 agent active` (`AGENT_OK` / `AGENT_MISSING`)
  2. `Earmark cap check` (`CAP_OK` / `OVER_CAP`)
  3. `Merchant allowlist` (`MERCHANT_OK` / `DENIED`)
  4. `Gas fee sponsored` (`GAS_FREE`)
- `web/src/lib/x402-router.ts` routes Concordium Testnet challenges (`ccd:4221332d34e1694168c2a0c0b3fd0f27`) to `@x402/concordium` with facilitator-sponsored gas (`0 CCD` user gas) and optionally routes `eip155:*` challenges to `@x402/evm` when `EVM_AGENT_PRIVATE_KEY` is present on the server. Over-cap or disallowed requests are blocked prior to signing with zero microCCD moved.

### 5. Unified `/activity` Ledger & EU AI Act Article 12 Audit Export
- `/activity` unifies `x402 Settlement` receipts, `Funded Earmark` deposits, `Defunded Earmark` withdrawals, and `Blocked` (`CONCORDIUM_X402_BLOCKED`) policy attempts in reverse chronological order, complete with category pills and human-readable network badges (`Concordium Testnet`, `Base Sepolia`, `Arbitrum Sepolia`, etc.).
- **Hybrid Privacy Gate:** Public `CIS-8004` agent settlements and blocked attempts remain visible for auditors and judges without requiring a wallet extension, while personal wallet funding and defunding transfers unlock when the matching Concordium Wallet is connected.
- **Article 12 Compliance Export:** `web/src/lib/audit-export.ts` generates read-only `eu-ai-act-article-12-audit-v1` JSON bundles directly in the browser from `/` receipts, sequential chain steps, and `/activity` rows.

---

## End-to-End Flow

```text
[Personal Concordium Wallet / Judge Sandbox]
       │  1. Connect Wallet & Fund Earmark (or open /judge for 50% Testnet pool)
       ▼
[Append-Only Mandate Ledger (Neon PostgreSQL)]
       │  2. protect_mandate(), protect_attempt() & check_ledger() enforce spend ceiling
       ▼
[Gemini Tool Planner (/api/concordium/chain)] ──> [4 Live x402 Tools (/api/merchant/tools/[toolId])]
       │  3. Per-step HTTP 402 challenge -> 4/4 deterministic Neon policy checks
       ▼
[Multichain x402 Router (@x402/concordium primary + optional @x402/evm)]
       │  4. Sponsored settlement on Concordium Testnet (0 CCD user gas)
       ▼
[CCDExplorer Finality + /activity Ledger + EU AI Act Article 12 JSON Export]
```

---

## Environment Variables & Local Development

Copy `web/.env.example` to `web/.env.local` and supply your server-only credentials. Never prefix signing keys, database URLs, or API tokens with `NEXT_PUBLIC_`.

| Variable | Required | Scope | Purpose |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` | Yes | Server | Neon PostgreSQL connection string hosting `earmark_paypal.*` tables |
| `CONCORDIUM_AGENT_ID` | Yes | Server | Registered `CIS-8004` agent identifier |
| `CONCORDIUM_AGENT_ADDRESS` | Yes | Server | Concordium Testnet agent account address (distinct from merchant and sponsor) |
| `CONCORDIUM_AGENT_PRIVATE_KEY` | Yes | Server | Concordium Testnet agent signing key for `x402` payment payloads |
| `CONCORDIUM_MERCHANT_ADDRESS` | Yes | Server | Concordium Testnet recipient address for local `x402` merchant tools |
| `CONCORDIUM_SPONSOR_ADDRESS` | Yes | Server | Concordium Testnet fee-payer account address (`0 CCD` user gas) |
| `CONCORDIUM_SPONSOR_PRIVATE_KEY` | Yes | Server | Sponsor signing key for `@x402/concordium` facilitator settlement |
| `CONCORDIUM_EXPLORER_BASE` | Optional | Server | Defaults to `https://ccdexplorer.io/testnet` |
| `GEMINI_API_KEY` | Optional | Server | Enables Gemini function calling (`select_x402_tools`) and grounded offer discovery |
| `EVM_AGENT_PRIVATE_KEY` | Optional | Server | Activates secondary EVM `x402` (`eip155:*`) rail (`Standby` when unset) |
| `AUTH_SECRET` | Optional | Server | HMAC key for `HttpOnly` `earmark_session` cookies |

### Database Migrations (Neon PostgreSQL)

Apply the schema files in order against your Neon database:
1. `database/paypal/001_sandbox.sql` (core `mandates`, `attempts`, `approved_merchants`, `audit` tables and immutability triggers)
2. `database/paypal/002_owner_address.sql` (nullable `owner_address` isolation columns and indexes)
3. `database/paypal/003_multichain_rail.sql` (nullable `attempts.network` column)
4. `database/paypal/004_x402_tools.sql` (nullable `attempts.tool_id` and `attempts.category` columns)

### Run Locally

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) for the main console, [http://localhost:3000/judge](http://localhost:3000/judge) for the pre-funded Judge Sandbox, and [http://localhost:3000/activity](http://localhost:3000/activity) for the live activity and Article 12 audit feed.
