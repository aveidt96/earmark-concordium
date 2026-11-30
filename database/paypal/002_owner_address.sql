-- Per-user Concordium wallet isolation.
-- Adds nullable owner_address TEXT columns and partial indexes so legacy rows
-- (owner_address IS NULL) remain untouched and visible in public /activity.
-- Triggers protect_mandate(), protect_attempt(), audit_append_only(), and
-- check_ledger() remain intact.

ALTER TABLE earmark_paypal.mandates ADD COLUMN IF NOT EXISTS owner_address TEXT;
ALTER TABLE earmark_paypal.attempts ADD COLUMN IF NOT EXISTS owner_address TEXT;
ALTER TABLE earmark_paypal.audit ADD COLUMN IF NOT EXISTS owner_address TEXT;

CREATE INDEX IF NOT EXISTS mandates_owner_address_created_idx
  ON earmark_paypal.mandates (owner_address, created_at DESC)
  WHERE owner_address IS NOT NULL;

CREATE INDEX IF NOT EXISTS attempts_owner_address_created_idx
  ON earmark_paypal.attempts (owner_address, created_at DESC)
  WHERE owner_address IS NOT NULL;

CREATE INDEX IF NOT EXISTS audit_owner_address_created_idx
  ON earmark_paypal.audit (owner_address, created_at DESC)
  WHERE owner_address IS NOT NULL;
