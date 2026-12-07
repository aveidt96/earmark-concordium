-- Additive Neon-backed payment idempotency (request_id) and policy_version tracking.
-- Preserves all append-only, single-attempt, and ledger check triggers on
-- earmark_paypal.mandates, earmark_paypal.attempts, and earmark_paypal.audit.

ALTER TABLE earmark_paypal.attempts
  ADD COLUMN IF NOT EXISTS request_id TEXT,
  ADD COLUMN IF NOT EXISTS policy_version TEXT DEFAULT 'neon-policy-v1';

CREATE UNIQUE INDEX IF NOT EXISTS attempts_request_id_uidx
  ON earmark_paypal.attempts (request_id)
  WHERE request_id IS NOT NULL;
