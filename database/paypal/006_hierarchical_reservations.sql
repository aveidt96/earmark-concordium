-- Isolated hierarchical parent/child agent budget reservations with TTL expiry
-- and per-intent request_id idempotency.
-- Does not alter existing earmark_paypal.mandates, attempts, or audit triggers.

CREATE SCHEMA IF NOT EXISTS earmark_paypal;

CREATE TABLE IF NOT EXISTS earmark_paypal.parent_mandates (
  parent_id TEXT PRIMARY KEY,
  parent_cap_minor BIGINT NOT NULL CHECK (parent_cap_minor >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS earmark_paypal.child_agent_caps (
  parent_id TEXT NOT NULL REFERENCES earmark_paypal.parent_mandates(parent_id) ON DELETE CASCADE,
  child_agent_id TEXT NOT NULL,
  individual_cap_minor BIGINT NOT NULL CHECK (individual_cap_minor >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (parent_id, child_agent_id)
);

CREATE TABLE IF NOT EXISTS earmark_paypal.reservations (
  reservation_id TEXT PRIMARY KEY,
  parent_id TEXT NOT NULL REFERENCES earmark_paypal.parent_mandates(parent_id) ON DELETE CASCADE,
  child_agent_id TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  status TEXT NOT NULL CHECK (status IN ('RESERVED', 'SETTLED', 'EXPIRED', 'RELEASED')),
  tx_hash TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (parent_id, child_agent_id)
    REFERENCES earmark_paypal.child_agent_caps(parent_id, child_agent_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS reservations_parent_status_expires_idx
  ON earmark_paypal.reservations (parent_id, status, expires_at);
