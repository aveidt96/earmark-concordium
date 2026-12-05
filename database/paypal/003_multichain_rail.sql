-- Strictly additive multichain x402 network/rail column on attempts.
-- Nullable with default 'concordium-testnet' so rolling back to working-end
-- never breaks queries or existing triggers (protect_attempt, check_ledger).

ALTER TABLE earmark_paypal.attempts
  ADD COLUMN IF NOT EXISTS network TEXT DEFAULT 'concordium-testnet';
