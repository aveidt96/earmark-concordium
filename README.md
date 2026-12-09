# Earmark (Concordium x402)

Autonomous AI commerce agent with two-tier wallet custody, `CIS-8004` on-chain agent verification, append-only Neon PostgreSQL spending mandates, end-to-end `request_id` idempotency, hierarchical parent/child agent reservations, sponsored `@x402/concordium` micropayments, and one-click EU AI Act Article 12 JSON audit exports.

## Live Production Links & Demo Video

- **Demo Video (YouTube):** [Watch the Earmark Demo](https://www.youtube.com/watch?v=XXlPFWsTeeo)
- **Zero-Wallet Judge Sandbox:** [https://earmark-concordium.vercel.app/judge](https://earmark-concordium.vercel.app/judge) (pre-funded Testnet sandbox, zero wallet setup required)
- **Public Audit Ledger & Article 12 Export:** [https://earmark-concordium.vercel.app/activity](https://earmark-concordium.vercel.app/activity)
- **Hierarchical Multi-Agent Reservations API:** [https://earmark-concordium.vercel.app/api/concordium/reservations](https://earmark-concordium.vercel.app/api/concordium/reservations)
- **Main Application:** [https://earmark-concordium.vercel.app](https://earmark-concordium.vercel.app)
- **Source Repository:** [https://github.com/aveidt96/earmark-concordium](https://github.com/aveidt96/earmark-concordium) (default branch: `main`)
- **Primary Rail:** Concordium Testnet (`ccd:4221332d34e1694168c2a0c0b3fd0f27`, `CIS-8004` + `@x402/concordium`) with optional EVM `x402` (`eip155:*`) rail

---

## 60-Second Judge Walkthrough

1. **Enter the pre-funded sandbox:** Open [`/judge`](https://earmark-concordium.vercel.app/judge). Earmark mints an `HttpOnly` sandbox session backed by an active Neon mandate (`Fund`/`Defund` locked so the shared Testnet pool cannot be drained).
2. **Verify agent identity and active rails:** Click the top-bar `CIS-8004` badge to inspect the verified Concordium agent identifier, live `ccdexplorer.io/testnet` account link, and server-side **Payment Rails** status (`Concordium Testnet · Primary`, `EVM x402 (eip155:*) · Active` or `Standby`).
3. **Run a multi-tool `x402` chain in one click:** In the console drawer (**Available x402 Tools (4)**), click **Run Due Diligence Chain (3 live tools · 0.30 CCD)**. Earmark executes three sequential `HTTP 402` tool calls, enforcing Neon spending policy before every signature, settling on Concordium Testnet with `0 CCD` user gas, and streaming back live DeFiLlama, Base RPC, and Concordium Wallet Proxy responses while decrementing the remaining mandate balance step-by-step.
4. **Verify pre-sign cap blocking (optional):** Expand **Available x402 Tools (4)** and click **Test 4-Tool Cap Block (0.65 CCD)** on a tighter mandate to watch the high-cost `risk-simulation` (`0.35 CCD`) step halt before signing (`Gas: Not signed`) with `CONCORDIUM_X402_BLOCKED` recorded in the audit trail.
5. **Inspect on-chain finality and compliance export:** Click any `Tx ... ↗` link to open the finalized transaction on `ccdexplorer.io/testnet`, click **Download Audit Log (JSON)** to export an EU AI Act Article 12 (`eu-ai-act-article-12-audit-v1`) bundle, and open [`/activity`](https://earmark-concordium.vercel.app/activity) to review category badges, network badges, settled receipts, and policy-blocked entries.

---

## Core Security & Treasury Guarantees

- **Pre-sign policy evaluation (`Gas: Not signed`):** Google Gemini handles tool planning and offer discovery, while Neon PostgreSQL triggers (`protect_mandate`, `protect_attempt`, `check_ledger`, `audit_append_only`) enforce spending caps, merchant allowlists, and append-only auditability before any `x402` payload is signed. Blocked requests never sign a transaction, move `0 microCCD`, report `Gas: Not signed`, and log `CONCORDIUM_X402_BLOCKED`.
- **End-to-end `request_id` / `Idempotency-Key` deduplication:** Frontend checkout and chain components (`web/src/components/concordium-settle.tsx`, `web/src/components/x402-tools-drawer.tsx`, `web/src/components/purchasing-chat.tsx`) generate a per-intent `crypto.randomUUID()`, send it in both the `Idempotency-Key` header and JSON `requestId` field, reuse the exact same ID across retries of failed or timed-out attempts, and rotate to a fresh UUID only when inputs change or after completion. On the backend, Neon enforces uniqueness with the partial unique index `attempts_request_id_uidx` (`database/paypal/005_request_idempotency.sql`) and stamps `policy_version: "neon-policy-v1"` on every settled attempt and blocked audit entry. Replayed requests return `idempotentReplay: true` from Neon without re-signing or double-charging.
- **Hierarchical parent/child agent reservations (`/api/concordium/reservations`):** Isolated multi-agent treasury tables (`database/paypal/006_hierarchical_reservations.sql`: `earmark_paypal.parent_mandates`, `earmark_paypal.child_agent_caps`, `earmark_paypal.reservations`) enforce shared parent ceilings and per-child sub-caps inside a PostgreSQL `FOR UPDATE` transaction. Expired holds (`expires_at <= NOW()`) are automatically swept to `EXPIRED`, sibling over-cap attempts are blocked at reservation time (`403 PARENT_CAP_EXCEEDED` / `CHILD_CAP_EXCEEDED`), and `request_id` reconciliation returns `200` (`idempotentReplay: true`) for active/settled holds, `409` (`RESERVATION_RELEASED`) for released holds, or `410` (`RESERVATION_EXPIRED`) for expired holds.
- **EU AI Act Article 12 JSON audit bundle export (`eu-ai-act-article-12-audit-v1`):** Every settled or policy-blocked `x402` call exports a structured JSON compliance record directly in the browser from `/`, `/judge`, chain steps, and `/activity`, capturing `CIS-8004` identity, immutable mandate snapshot, `requestId`, `policyVersion`, decision trace, and live explorer links with zero secret exposure.
- **Zero-trust two-tier custody & `CIS-8004` identity:** Personal Concordium Wallets never hand signing keys to the agent. Users fund a scoped **Earmark Balance** in CCD (`1 CCD = 1,000,000 microCCD`) and can sweep unspent funds back anytime via **Defund Earmark**. The agent is anchored on Concordium's `CIS-8004` on-chain registry using Concordium's zero-knowledge identity layer.

---

## Live Multi-Category x402 Tool Catalog

All four tools are served via `/api/merchant/tools/[toolId]`, issue canonical Concordium Testnet `HTTP 402` challenges (`ccd:4221332d34e1694168c2a0c0b3fd0f27`), and fetch keyless live public data with a 4-second `AbortSignal.timeout` and structured fallback so upstream rate limits never trigger HTTP 500 errors. The original `/api/merchant/mock-402` endpoint remains intact for backwards compatibility.

| Tool ID | Name | Category | Price (CCD) | Price (microCCD) | Live Data Source | Purpose |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `market-pulse` | Market Pulse | `market-data` | `0.05 CCD` | `50000` | DeFiLlama (`/v2/chains`, `/tvl/aave`) | Live aggregate DeFi and protocol TVL metrics |
| `contract-audit` | Contract Audit | `security` | `0.10 CCD` | `100000` | Base Public RPC (`eth_getCode`, EIP-1967 slot) | On-chain bytecode size, proxy/EOA check, and deterministic risk flags |
| `entity-kyb` | Entity KYB | `compliance` | `0.15 CCD` | `150000` | Concordium Wallet Proxy (`/v1/accBalance`) | Live Concordium Testnet account state and `CIS-8004` counterparty verification |
| `risk-simulation` | Risk Simulation | `compute` | `0.35 CCD` | `350000` | DeFiLlama TVL + `coins.llama.fi` prices | Downside liquidity shock stress score (intentionally priced so 4-tool chains at `0.65 CCD` trigger deterministic cap blocks on tighter mandates) |

Sequential execution is orchestrated by `POST /api/concordium/chain`, which plans ordered tool calls via Google Gemini function calling (`select_x402_tools` with a deterministic prompt-parser fallback), re-checks the active Neon mandate before every payment, decrements the balance step-by-step, and halts cleanly on cap or category violations.

---

## Quick Verification Commands

### 1. Hierarchical Parent/Child Reservations (Live Public Endpoint)

Seed a shared `0.40 CCD` parent mandate with two `0.30 CCD` child agents, reserve `0.25 CCD` for `child-a`, verify that `child-b` is blocked at reservation time (`403 PARENT_CAP_EXCEEDED`), and verify that retrying `child-a` with the same `Idempotency-Key` replays the original reservation (`idempotentReplay: true`):

```bash
BASE="https://earmark-concordium.vercel.app/api/concordium/reservations"
PID="verify-$(date +%s)"

# 1. Seed parent (0.40 CCD) and two children (0.30 CCD each)
curl -sS -X POST "$BASE" \
  -H "Content-Type: application/json" \
  -d "{\"action\":\"seed\",\"parentId\":\"$PID\",\"parentCapCcd\":0.40,\"reset\":true,\"children\":[{\"childAgentId\":\"child-a\",\"individualCapCcd\":0.30},{\"childAgentId\":\"child-b\",\"individualCapCcd\":0.30}]}"

# 2. Reserve 0.25 CCD for child-a (HTTP 201)
curl -sS -X POST "$BASE" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: ${PID}-a1" \
  -d "{\"action\":\"reserve\",\"parentId\":\"$PID\",\"childAgentId\":\"child-a\",\"amountCcd\":0.25,\"ttlSeconds\":60}"

# 3. Attempt 0.25 CCD for child-b -> blocked at reservation stage (HTTP 403 PARENT_CAP_EXCEEDED)
curl -sS -X POST "$BASE" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: ${PID}-b1" \
  -d "{\"action\":\"reserve\",\"parentId\":\"$PID\",\"childAgentId\":\"child-b\",\"amountCcd\":0.25,\"ttlSeconds\":60}"

# 4. Retry child-a with identical Idempotency-Key -> HTTP 200 idempotentReplay: true
curl -sS -X POST "$BASE" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: ${PID}-a1" \
  -d "{\"action\":\"reserve\",\"parentId\":\"$PID\",\"childAgentId\":\"child-a\",\"amountCcd\":0.25,\"ttlSeconds\":60}"
```

### 2. Multi-Tool x402 Chain with `Idempotency-Key`

Requires an authenticated `earmark_session` cookie (obtained automatically when visiting [`/judge`](https://earmark-concordium.vercel.app/judge)):

```bash
curl -sS -X POST "https://earmark-concordium.vercel.app/api/concordium/chain" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: chain-demo-001" \
  -H "Cookie: earmark_session=<SESSION_COOKIE>" \
  -d '{
    "instruction": "Run live due diligence: fetch DeFiLlama market pulse, audit contract bytecode, and verify Concordium entity KYB.",
    "toolIds": ["market-pulse", "contract-audit", "entity-kyb"],
    "requestId": "chain-demo-001"
  }'
```

### 3. Verified Concordium Testnet Settlement

Earmark's sponsored `@x402/concordium` settlement path is verified on Concordium Testnet (`CCDExplorer` block `51,859,221`), with live receipts and explorer links continuously published on [`/activity`](https://earmark-concordium.vercel.app/activity) and `GET /api/concordium/settle`.

---

## Architecture & Stack

- **AI Planning:** Google Gemini (`select_x402_tools` function calling + grounded discovery with deterministic fallback)
- **Deterministic Policy & Audit Ledger:** Neon PostgreSQL (`earmark_paypal.*` schema, immutability triggers, partial unique idempotency index `attempts_request_id_uidx`, hierarchical reservation tables)
- **Micropayment Settlement:** `@x402/concordium` primary rail (`ccd:4221332d34e1694168c2a0c0b3fd0f27`, facilitator-sponsored `0 CCD` user gas) + self-hosted multichain router (`web/src/lib/x402-router.ts`) with optional `@x402/evm` (`eip155:*`) rail
- **On-Chain Identity:** Concordium `CIS-8004` agent registry with zero-knowledge identity verification

```text
[Personal Concordium Wallet / Judge Sandbox (/judge)]
       │  1. Connect Wallet & Fund Earmark (or open /judge sandbox)
       ▼
[Append-Only Mandate & Reservation Ledger (Neon PostgreSQL)]
       │  2. protect_mandate(), protect_attempt(), check_ledger() & attempts_request_id_uidx
       ▼
[Gemini Tool Planner (/api/concordium/chain)] ──> [4 Live x402 Tools (/api/merchant/tools/[toolId])]
       │  3. Per-step HTTP 402 challenge -> 4/4 pre-sign policy checks (Gas: Not signed on block)
       ▼
[Multichain x402 Router (@x402/concordium primary + optional @x402/evm)]
       │  4. Sponsored settlement on Concordium Testnet (0 CCD user gas)
       ▼
[CCDExplorer Finality + /activity Ledger + EU AI Act Article 12 JSON Export]
```

---

## Path to Mainnet Production

Earmark runs live on Concordium Testnet today. Moving to Mainnet production follows an incremental hardening path:

1. **Mainnet network and registry switch:** Point `@x402/concordium` to Concordium Mainnet (`ccd:9dd9ca4d19e9393877d2c44b70f89acb`), register the production `CIS-8004` agent identity, and update `CONCORDIUM_EXPLORER_BASE` to `https://ccdexplorer.io/mainnet`.
2. **HSM / KMS key custody:** Replace raw server environment signing keys (`CONCORDIUM_AGENT_PRIVATE_KEY`, `CONCORDIUM_SPONSOR_PRIVATE_KEY`, optional `EVM_AGENT_PRIVATE_KEY`) with cloud KMS/HSM signers and per-epoch sponsor gas ceilings.
3. **Production Neon cluster and roles:** Provision a dedicated production Neon PostgreSQL cluster with least-privilege DB roles so the application role can only append mandates, attempts, reservations, and audit entries while trigger functions remain owner-locked.
4. **Expanded policy rules and merchant onboarding:** Enable per-mandate category allowlists, velocity limits, signed merchant manifests, and webhook reconciliation for external third-party `x402` API providers.
5. **Multichain production activation:** Enable the optional `@x402/evm` rail (`eip155:8453` Base, `eip155:42161` Arbitrum) alongside Concordium Mainnet under the same Neon policy boundary.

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
5. `database/paypal/005_request_idempotency.sql` (`attempts.request_id`, `attempts.policy_version`, and partial unique index `attempts_request_id_uidx`)
6. `database/paypal/006_hierarchical_reservations.sql` (`parent_mandates`, `child_agent_caps`, `reservations`, and `reservations_parent_status_expires_idx`)

### Run Locally

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) for the main console, [http://localhost:3000/judge](http://localhost:3000/judge) for the pre-funded Judge Sandbox, and [http://localhost:3000/activity](http://localhost:3000/activity) for the live activity and Article 12 audit feed.
