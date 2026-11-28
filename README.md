# Earmark (Concordium x402)

Autonomous AI commerce agent with two-tier wallet custody, `CIS-8004` on-chain agent verification, append-only PostgreSQL spending mandates, and sponsored `@x402/concordium` settlement.

- **Live Application:** [https://earmark-concordium.vercel.app](https://earmark-concordium.vercel.app)
- **Source Repository:** [https://github.com/aveidt96/earmark-concordium](https://github.com/aveidt96/earmark-concordium) (branch: `feat/concordium-x402`)
- **Network:** Concordium Testnet (`CIS-8004` Agent Registry + `@x402/concordium`)

---

## Overview

Autonomous agents that hold unrestricted signing keys to a user's primary wallet create an unacceptable blast radius: a single prompt injection or hallucinated vendor quote can drain funds. Earmark solves this by separating **probabilistic AI discovery** (Google Gemini) from **deterministic financial enforcement** (PostgreSQL trigger-protected mandates and scoped Concordium execution).

Users keep their personal Concordium Wallet isolated, pre-fund a dedicated **Earmark Balance** in CCD (`1 CCD = 1,000,000 microCCD`), and let the `CIS-8004`-verified agent discover merchants, verify policy rules, and settle HTTP `402 Payment Required` challenges on Concordium Testnet with zero user gas fees.

---

## Core Architecture & Features

### 1. Two-Tier Custody (`Main Wallet` <-> `Earmark Balance`)
- **Client-Side Main Wallet Isolation:** Connects to the Concordium Wallet browser extension purely on the client side to display personal CCD holdings without exposing main wallet signing keys to backend agent execution.
- **Bidirectional Allowance Controls:** Users allot spending power via **Fund Earmark** (`10 CCD`, `100 CCD`, or custom CCD amounts) and sweep unspent funds back to their personal wallet anytime via **Defund Earmark** (including a one-click **Max** sweep).

### 2. Protocol-Level Agent Accountability (`CIS-8004`)
- Earmark is registered in Concordium's On-Chain Agent Registry (`CIS-8004`), anchoring the agent to a real-world identity verified at the protocol layer via Concordium's zero-knowledge identity framework.
- Merchants and `x402` facilitators verify active agent status (`Verified by Concordium (CIS-8004)`) without accessing underlying personal KYC data.

### 3. Append-Only Spending Mandates (Neon PostgreSQL Triggers)
- Spending ceilings are enforced at the database layer in `earmark_paypal.mandates` via two triggers:
  - `protect_mandate()` blocks any in-place `UPDATE` modifying `cap_minor` (`MANDATE_POLICY_IMMUTABLE`).
  - `check_ledger()` reconciles `reserved_minor` and `consumed_minor` against recorded payment attempts.
- Funding or defunding appends a new `ACTIVE` mandate row carrying forward the verified microCCD balance delta, creating a tamper-evident epoch history on `/mandates`.

### 4. Sponsored `@x402/concordium` Settlement & Deterministic Blocking
- Before signing any `x402` challenge, Earmark evaluates four live policy checks on Checkout (`/`):
  1. `CIS-8004 agent active` (`AGENT_OK` / `AGENT_MISSING`)
  2. `Earmark cap check` (`CAP_OK` / `OVER_CAP`)
  3. `Merchant allowlist` (`MERCHANT_OK` / `DENIED`)
  4. `Gas fee sponsored` (`GAS_FREE`)
- Valid challenges settle on Concordium Testnet via `@x402/concordium` with facilitator-sponsored gas (`0 CCD` user gas) and direct `testnet.ccdexplorer.io` transaction receipts. Prompt injections or over-allowance requests are blocked prior to signing with zero microCCD moved.

### 5. Unified `/activity` Ledger with Hybrid Privacy Gate
- `/activity` unifies `x402 Settlement` receipts, `Funded Earmark` deposits, `Defunded Earmark` withdrawals, and `Blocked` policy attempts in reverse chronological order.
- **Hybrid Privacy Gate:** Public `CIS-8004` agent settlements and blocked attempts remain visible for auditors and judges without requiring a wallet extension, while personal wallet funding and defunding transfers unlock when the matching Concordium Wallet is connected.

---

## End-to-End Flow

```text
[Personal Concordium Wallet]
       │  1. Connect Wallet & Fund Earmark (CCD -> microCCD)
       ▼
[Append-Only Mandate Ledger (Neon PostgreSQL)]
       │  2. protect_mandate() & check_ledger() enforce spend ceiling
       ▼
[Earmark AI (Gemini Discovery)] ──> [Merchant HTTP 402 Challenge]
       │  3. Evaluates 4/4 deterministic policy checks (CIS-8004, Cap, Allowlist, Gas)
       ▼
[@x402/concordium Facilitator]
       │  4. Sponsored settlement on Concordium Testnet (0 CCD user gas)
       ▼
[CCDExplorer Finality + Unified /activity Audit Trail]
```
