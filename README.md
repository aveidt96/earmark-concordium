# Earmark v2.0.0

Rail-agnostic, fail-closed AI spend-control firewall with two-tier wallet custody, `CIS-8004` on-chain agent identity, append-only Neon PostgreSQL spending mandates (`CCD` and `USDC`), end-to-end `request_id` idempotency, EU AI Act Article 14 step-up human approvals, a zero-dependency Streamable HTTP MCP server (`/api/mcp`), and EU AI Act Article 12 JSON audit exports.

## v2.0.0 Release Overview

- **Hackathon Snapshot Preserved (`v1.0-hackathon-submission` -> `ac26158`):** The Encode Club Concordium Trusted Agents Hackathon submission is preserved on tag `v1.0-hackathon-submission` with full backwards compatibility on `/judge`, `/api/concordium/settle`, `/api/concordium/chain`, and `/api/concordium/reservations`.
- **v2.0.0 (`main` / tag `v2.0.0`):** Decouples the Neon policy firewall from x402 via a modular `PaymentAdapter` layer supporting Concordium Testnet (`x402-concordium`, `direct-transfer-concordium`) and Base Sepolia USDC (`evm-erc20-base-sepolia`), adds cross-rail currency isolation, non-blocking EU AI Act Article 14 step-up HITL approvals, a 5-tool Streamable HTTP MCP server, multi-currency mandates, sponsor gas health monitoring (`/api/health`), and an integrated Operator Control Center UI.

## Live Production Links & Demo Video

- **Demo Video (YouTube):** [Watch the Earmark Demo](https://www.youtube.com/watch?v=XXlPFWsTeeo)
- **Zero-Wallet Judge Sandbox:** [https://earmark-concordium.vercel.app/judge](https://earmark-concordium.vercel.app/judge) (pre-funded Testnet sandbox, zero wallet setup required)
- **Main Application & v2 Operator Console:** [https://earmark-concordium.vercel.app](https://earmark-concordium.vercel.app)
- **Public Audit Ledger & Article 12 Export:** [https://earmark-concordium.vercel.app/activity](https://earmark-concordium.vercel.app/activity)
- **Streamable HTTP MCP Server:** [https://earmark-concordium.vercel.app/api/mcp](https://earmark-concordium.vercel.app/api/mcp)
- **Supported Payment Rails Discovery:** [https://earmark-concordium.vercel.app/api/payments/rails](https://earmark-concordium.vercel.app/api/payments/rails)
- **Operational Health Endpoint:** [https://earmark-concordium.vercel.app/api/health](https://earmark-concordium.vercel.app/api/health)
- **Hierarchical Multi-Agent Reservations API:** [https://earmark-concordium.vercel.app/api/concordium/reservations](https://earmark-concordium.vercel.app/api/concordium/reservations)
- **Source Repository:** [https://github.com/aveidt96/earmark-concordium](https://github.com/aveidt96/earmark-concordium) (default branch: `main`)

---

## Live Verification (`v2.0.1`)

### Release & Live Links

- **GitHub Release (`v2.0.1`, tagged at `b71fd27`):** [https://github.com/aveidt96/earmark-concordium/releases/tag/v2.0.1](https://github.com/aveidt96/earmark-concordium/releases/tag/v2.0.1)
- **Production Console:** [https://earmark-concordium.vercel.app](https://earmark-concordium.vercel.app)
- **Read-Only Judge Sandbox:** [https://earmark-concordium.vercel.app/judge](https://earmark-concordium.vercel.app/judge)
- **MCP Endpoint (`2025-03-26` Streamable HTTP):** [https://earmark-concordium.vercel.app/api/mcp](https://earmark-concordium.vercel.app/api/mcp)

### Base Sepolia USDC (`eip155:84532`) Step-Up HITL Settlement

- **Transfer:** `0.100000 USDC` (`100000` microUSDC) via EU AI Act Art. 14 Step-Up approval (`PENDING_APPROVAL` -> `Approve & Execute`)
- **BaseScan TX:** [https://sepolia.basescan.org/tx/0xe43a0a65bab40008a23177e6a0f32fd85084ae84cb6f9fb360684cd09da3d6ad](https://sepolia.basescan.org/tx/0xe43a0a65bab40008a23177e6a0f32fd85084ae84cb6f9fb360684cd09da3d6ad)
- **Block / Status:** `74702726` / `0x1` (`2026-12-21T14:13:33.893Z`)
- **Agent Wallet:** [`0x9B27eDD511E3d384d86752beC13B69C188bF3e17`](https://sepolia.basescan.org/address/0x9B27eDD511E3d384d86752beC13B69C188bF3e17)
- **Allowlisted Recipient:** `0xd13194886447680Cf44d3B667a7C54Ba93d4Dac0`
- **USDC Contract:** `0x036CbD53842c5426634e7929541eC2318f3dCF7e`
- **Gas / Total Fee:** `62,159` gas @ `0.006 Gwei` (`0.000000372954045697 ETH` L2 + L1)
- **Neon Ledger Match:** `attemptId` `b5cdb55e-87cb-4b50-b5fd-8c0f835ed755`, `mandateId` `444b24d7-5f39-4625-b403-9d71a9020fd1` (`capMinor: 10000000`, `consumedMinor: 100000`), `requestId` `157dbc0d-5d98-47ba-80a1-56aa091f9327`, `state: SUCCEEDED` / `budgetState: CONSUMED`, `policyVersion: neon-policy-v1`

### External MCP E2E & REST/MCP Parity (`6/6 PASS`)

- Verified `initialize` + `tools/list` (`5/5` tools) + `earmark_list_rails` (`3/3` rails sharing `listEnrichedPaymentRails()` across REST and MCP, exposing `configured: true`, `agentAddress`, and `agentExplorerUrl`).
- Verified fail-closed unauthenticated `earmark_balance` (`UNAUTHORIZED`), Bearer `/judge` balance read with explicit `mandate.currency`, cross-currency `CURRENCY_MISMATCH` block (no `txHash`), non-blocking `PENDING_APPROVAL` queuing with idempotent `requestId` replay, and `PAYMENT_APPROVAL_REQUESTED` audit log (`policyVersion: neon-policy-v1`, `oversight: eu-ai-act-article-14`).

---

## 7-Stage Fail-Closed Execution Pipeline

Every unified payment (`POST /api/payments/execute` and MCP `earmark_pay`, implemented in `web/src/lib/payment-adapters/executor.ts`) runs through 7 deterministic stages before any private key signs a transaction:

1. **Auth & Mandate Resolution:** Verifies `earmark_session` cookie or Bearer token, loads the caller's explicit `mandateId` (`404 MANDATE_NOT_FOUND` if missing, revoked, or unowned) or defaults to the active `CCD` mandate.
2. **Idempotency Replay Guard:** Queries `earmark_paypal.attempts` (`attempts_request_id_uidx`) by `request_id` + `owner_address` and replays settled receipts (`idempotentReplay: true`) without re-signing or double-charging.
3. **Pre-Sign Address Sanitization:** Adapter `quote()` rejects prefixed addresses (`ccd:<chain-id>:`, `eip155:<chain-id>:`), malformed encodings, zero addresses (`0x0000...0000`), and invalid mixed-case EIP-55 checksums (`400 INVALID_RECIPIENT_ADDRESS`).
4. **Cross-Rail Currency Isolation:** Compares resolved mandate currency against rail currency; mismatches fail closed with HTTP `403 CURRENCY_MISMATCH`, write `PAYMENT_POLICY_BLOCKED` to `earmark_paypal.audit`, and make zero external RPC calls.
5. **Allowlist & Deterministic Cap Enforcement:** Enforces `earmark_paypal.approved_merchants` (`403 UNAPPROVED_MERCHANT`), optional category allowlists, expiry, `per_transaction_minor`, and remaining `cap_minor` via `authorize()` before signing (`Gas: Not signed` on block).
6. **Step-Up Human-in-the-Loop Gate (EU AI Act Art. 14):** If `requireApproval: true` or amount exceeds `EARMARK_STEP_UP_THRESHOLD_MINOR`, queues a bound `PENDING` row in `earmark_paypal.payment_approvals` (15-min default TTL), logs `PAYMENT_APPROVAL_REQUESTED`, and returns HTTP `202 PENDING_APPROVAL` without moving funds.
7. **On-Chain Settlement & Audit Log (EU AI Act Art. 12):** Executes via the selected `PaymentAdapter`, debits Neon inside a `FOR UPDATE` transaction, records `policyVersion: "neon-policy-v1"` + `rail` in `earmark_paypal.audit`, and returns live explorer links.

---

## Supported Payment Rails (`GET /api/payments/rails`)

| Rail ID | Network | Asset | Gas Model | Capabilities |
| :--- | :--- | :--- | :--- | :--- |
| `x402-concordium` | Concordium Testnet (`ccd:4221332d34e1694168c2a0c0b3fd0f27`) | `CCD` | Sponsor-paid (`0 CCD` user gas) | HTTP 402 tool catalog (`market-pulse`, `contract-audit`, `entity-kyb`, `risk-simulation`), allowlist required |
| `direct-transfer-concordium` | Concordium Testnet (`ccd:4221332d34e1694168c2a0c0b3fd0f27`) | `CCD` | Sponsor-paid (`0 CCD` user gas) | Direct P2P CCD transfer (bare 50-char Base58), memo support, strict Neon allowlist |
| `evm-erc20-base-sepolia` | Base Sepolia (`eip155:84532`) | `USDC` | Agent-paid L2 gas (`viem`) | ERC-20 `transfer(address,uint256)` via `viem`, EIP-55 checksum validation, memo support, strict Neon allowlist |

---

## Streamable HTTP MCP Server (`/api/mcp`)

Earmark exposes a zero-dependency Streamable HTTP MCP Server (`JSON-RPC 2.0`, protocol version `2025-03-26`) at `/api/mcp`:

- **Manifest & Discovery:** `GET /api/mcp` and JSON-RPC `initialize` / `tools/list` require no authentication.
- **Auth Methods:** `Cookie: earmark_session=<token>` or `Authorization: Bearer <earmark_session_or_EARMARK_MCP_API_KEY>`.
- **5 Registered Tools:**
  1. `earmark_list_rails` *(public)*: Lists all 3 registered payment adapters and capabilities.
  2. `earmark_balance` *(auth)*: Returns active mandate allowance, live Concordium agent balance, and sponsor gas health (`sponsorLowGas`).
  3. `earmark_pay` *(auth)*: Executes a policy-gated, idempotent payment across any rail (supports `mandateId` and `requireApproval: true`; returns MCP `isError: true` on pre-sign firewall blocks and non-error `status: "PENDING_APPROVAL"` on HTTP `202`).
  4. `earmark_list_approvals` *(auth)*: Lists pending or resolved step-up approvals (`status: "PENDING" | "ALL"`) with auto-expiry.
  5. `earmark_audit_log` *(auth)*: Reads recent `neon-policy-v1` settlements and policy-blocked audit events scoped to the authenticated owner.

### MCP Client Configuration

```json
{
  "mcpServers": {
    "earmark": {
      "type": "http",
      "url": "https://earmark-concordium.vercel.app/api/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_EARMARK_TOKEN>"
      }
    }
  }
}
```

---

## Multi-Currency Mandates & Step-Up Approvals (HITL)

- **Multi-Currency Mandates (`GET/POST /api/payments/mandates`):**
  - `GET /api/payments/mandates` returns all `ACTIVE` mandates (`CCD` and `USDC`) with normalized `availableMinor`, `perTransactionMinor`, `expiresAt`, and `approvedMerchants`.
  - `POST /api/payments/mandates` creates or atomically rotates a mandate for the requested currency (`CCD` or `USDC`) without revoking active mandates of the other currency.
  - Explicit `mandateId` routing is supported in `POST /api/payments/execute`, MCP `earmark_pay`, and the Console UI **Active Mandate** switcher bar.
- **Step-Up Approvals Queue (EU AI Act Art. 14):**
  - `GET /api/payments/approvals?status=ALL&limit=20` lists pending and resolved approvals (auto-expiring stale rows after 15 minutes).
  - `POST /api/payments/approvals/[id]/approve` locks the row (`FOR UPDATE`), verifies ownership and TTL, executes the bound `intent_payload`, updates the row to `EXECUTED` with `tx_hash`, and logs `PAYMENT_APPROVAL_GRANTED`.
  - `POST /api/payments/approvals/[id]/reject` marks the row `REJECTED` with an optional `{ note }` and logs `PAYMENT_APPROVAL_REJECTED` with zero funds moved.
- **Read-Only `/judge` Sandbox Protections:**
  - All mutating operator endpoints (`POST /api/concordium/mandates/rotate`, `POST /api/payments/mandates`, `POST /api/payments/approvals/[id]/approve`, `POST /api/payments/approvals/[id]/reject`, plus `Fund`/`Defund`) fail closed with HTTP `403 JUDGE_SANDBOX_READ_ONLY` on `/judge` sessions.

---

## 60-Second Judge Walkthrough

1. **Enter the pre-funded sandbox:** Open [`/judge`](https://earmark-concordium.vercel.app/judge). Earmark mints an `HttpOnly` sandbox session backed by an active Neon `CCD` mandate (read-only operator locks enforced).
2. **Verify agent identity and rails:** Click the top-bar `CIS-8004` badge to inspect the verified Concordium agent identifier and live `ccdexplorer.io/testnet` link.
3. **Run a multi-tool `x402` chain in one click:** In **Available x402 Tools (4)**, click **Run Due Diligence Chain (3 live tools · 0.30 CCD)** to settle three sequential live-data `HTTP 402` tool calls (`market-pulse`, `contract-audit`, `entity-kyb`) on Concordium Testnet with `0 CCD` user gas.
4. **Test the v2 Operator Control Center:** Below the chat panel, inspect all 3 rails in **Payment Rails & Unified Pay**, test pre-sign `403 CURRENCY_MISMATCH` by selecting `evm-erc20-base-sepolia` against the `CCD` mandate, check `requireApproval` to queue a `202 PENDING_APPROVAL` entry in **Step-Up Approvals**, and copy the MCP config in **Connect Agent (MCP)**.
5. **Inspect finality and compliance exports:** Click any `Tx ... ↗` link to open `ccdexplorer.io/testnet`, click **Download Audit Log (JSON)** (`eu-ai-act-article-12-audit-v1`), and review [`/activity`](https://earmark-concordium.vercel.app/activity).

---

## Live Multi-Category x402 Tool Catalog

All four tools are served via `/api/merchant/tools/[toolId]` (with `/api/merchant/mock-402` preserved for backwards compatibility) and use a 4-second `AbortSignal.timeout` with structured fallbacks:

| Tool ID | Name | Category | Price (CCD) | Price (microCCD) | Live Data Source |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `market-pulse` | Market Pulse | `market-data` | `0.05 CCD` | `50000` | DeFiLlama (`/v2/chains`, `/tvl/aave`) |
| `contract-audit` | Contract Audit | `security` | `0.10 CCD` | `100000` | Base Public RPC (`eth_getCode`, EIP-1967 slot) |
| `entity-kyb` | Entity KYB | `compliance` | `0.15 CCD` | `150000` | Concordium Wallet Proxy (`/v1/accBalance`) |
| `risk-simulation` | Risk Simulation | `compute` | `0.35 CCD` | `350000` | DeFiLlama TVL + `coins.llama.fi` prices |

---

## Ops, Health Monitoring & Environment Variables

- **Health Endpoint (`GET /api/health`):** Checks Neon PostgreSQL connectivity and query latency, Concordium agent wallet reachability, and sponsor gas balance (reports `status: "degraded"` and HTTP `503` when sponsor gas drops below `5 CCD` / `5000000` microCCD; `GET /api/concordium/balance` also surfaces `sponsorLowGas: true` as an amber banner in the console).
- **Verified Concordium Testnet Settlement:** Sponsored `@x402/concordium` finality is verified on Concordium Testnet (`CCDExplorer` block `51,859,221`) with live receipts published on [`/activity`](https://earmark-concordium.vercel.app/activity).

Copy `web/.env.example` to `web/.env.local` and supply server-only credentials. Never prefix secrets with `NEXT_PUBLIC_`.

| Variable | Required | Scope | Purpose |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` | Yes | Server | Neon PostgreSQL connection string hosting `earmark_paypal.*` tables |
| `CONCORDIUM_AGENT_ID` | Yes | Server | Registered `CIS-8004` agent identifier |
| `CONCORDIUM_AGENT_ADDRESS` | Yes | Server | Concordium Testnet agent account address (distinct from merchant and sponsor) |
| `CONCORDIUM_AGENT_PRIVATE_KEY` | Yes | Server | Concordium Testnet agent signing key |
| `CONCORDIUM_MERCHANT_ADDRESS` | Yes | Server | Concordium Testnet recipient address for local `x402` merchant tools |
| `CONCORDIUM_SPONSOR_ADDRESS` | Yes | Server | Concordium Testnet fee-payer account address (`0 CCD` user gas) |
| `CONCORDIUM_SPONSOR_PRIVATE_KEY` | Yes | Server | Sponsor signing key for `@x402/concordium` facilitator settlement |
| `CONCORDIUM_EXPLORER_BASE` | Optional | Server | Defaults to `https://ccdexplorer.io/testnet` |
| `GEMINI_API_KEY` | Optional | Server | Enables Gemini function calling (`select_x402_tools`) and grounded offer discovery |
| `AUTH_SECRET` | Optional | Server | HMAC key for `HttpOnly` `earmark_session` cookies |
| `EVM_AGENT_PRIVATE_KEY` | Optional | Server | Activates `evm-erc20-base-sepolia` (`USDC`) and optional EVM `x402` signing (`503 RAIL_NOT_CONFIGURED` when unset) |
| `EVM_BASE_SEPOLIA_RPC_URL` | Optional | Server | Override RPC endpoint for Base Sepolia (defaults to `https://sepolia.base.org`) |
| `EVM_BASE_SEPOLIA_USDC_ADDRESS` | Optional | Server | Override Base Sepolia USDC ERC-20 contract (defaults to `0x036CbD53842c5426634e7929541eC2318f3dCF7e`) |
| `EARMARK_STEP_UP_THRESHOLD_MINOR` | Optional | Server | Positive integer minor-unit threshold above which payments pause with `202 PENDING_APPROVAL` |
| `EARMARK_MCP_API_KEY` | Optional | Server | Static Bearer API key for headless external MCP agents |
| `ALLOW_JUDGE_APPROVALS` | Optional | Server | Set `"true"` only to allow approve/reject mutations on `/judge` (default fail-closed `403`) |

### Database Migrations (Neon PostgreSQL)

Apply the schema files in order against your Neon database (v2 tables `payment_approvals` and `mandates_currency_check` updates also bootstrap idempotently at runtime):
1. `database/paypal/001_sandbox.sql` (`mandates`, `attempts`, `approved_merchants`, `audit`, and immutability triggers)
2. `database/paypal/002_owner_address.sql` (`owner_address` isolation columns and indexes)
3. `database/paypal/003_multichain_rail.sql` (`attempts.network`)
4. `database/paypal/004_x402_tools.sql` (`attempts.tool_id`, `attempts.category`)
5. `database/paypal/005_request_idempotency.sql` (`attempts.request_id`, `attempts.policy_version`, `attempts_request_id_uidx`)
6. `database/paypal/006_hierarchical_reservations.sql` (`parent_mandates`, `child_agent_caps`, `reservations`)

### Run Locally

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) for the main console, [http://localhost:3000/judge](http://localhost:3000/judge) for the pre-funded Judge Sandbox, and [http://localhost:3000/activity](http://localhost:3000/activity) for the live activity and Article 12 audit feed.
