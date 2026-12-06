-- Additive nullable metadata columns for multi-category x402 tool settlements.
-- Preserves all append-only, single-attempt, and ledger check triggers on
-- earmark_paypal.mandates, earmark_paypal.attempts, and earmark_paypal.audit.

ALTER TABLE earmark_paypal.attempts
  ADD COLUMN IF NOT EXISTS tool_id TEXT;

ALTER TABLE earmark_paypal.attempts
  ADD COLUMN IF NOT EXISTS category TEXT;
