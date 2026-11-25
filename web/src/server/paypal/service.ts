import "server-only";
import {
  type Attempt,
  type Principal,
  fingerprint,
  newAttempt,
  parse,
  paymentInputSchema,
  PaymentError,
} from "./domain";
import {
  authorize,
  createMandate,
  requireIdentity,
  requireOwner,
} from "./policy";
import { type PaymentRepository } from "./repository";

export type PayPalGateway = {
  createOrder: (attempt: Attempt) => Promise<never>;
  getOrder: (orderId: string) => Promise<never>;
  captureOrder: (attempt: Attempt) => Promise<never>;
  getCapture: (captureId: string) => Promise<never>;
  verifyWebhook: (...args: unknown[]) => Promise<never>;
};

/** No methods here are registered as agent tools or unauthenticated financial routes. */
export class PayPalPaymentService {
  constructor(
    readonly repository: PaymentRepository,
    readonly gateway: PayPalGateway,
    private readonly now = Date.now,
    private readonly boundMerchantId?: string,
  ) {}
  private merchant(merchantId: string) {
    if (this.boundMerchantId && merchantId !== this.boundMerchantId)
      throw new PaymentError("MERCHANT_MISMATCH");
  }
  async createMandate(actor: Principal, raw: unknown) {
    const m = createMandate(actor, raw, this.now());
    for (const merchant of m.merchants) this.merchant(merchant);
    await this.repository.insertMandate(m);
    return m;
  }
  async revokeMandate(actor: Principal, mandateId: string) {
    return this.repository.mutate(mandateId, undefined, (tx) => {
      requireOwner(actor, tx.mandate.ownerId);
      for (const merchant of tx.mandate.merchants) this.merchant(merchant);
      if (tx.mandate.status === "ACTIVE") {
        tx.mandate.status = "REVOKED";
        tx.audit.push({ action: "MANDATE_REVOKED" });
      }
      return tx.mandate;
    });
  }
  async reserve(actor: Principal, raw: unknown) {
    const input = parse(paymentInputSchema, raw);
    this.merchant(input.merchantId);
    return this.repository.mutate(
      input.mandateId,
      { purchaseKey: input.purchaseKey },
      (tx) => {
        requireIdentity(actor, tx.mandate);
        if (tx.attempt) {
          if (tx.attempt.fingerprint !== fingerprint(input))
            throw new PaymentError("IDEMPOTENCY_CONFLICT");
          return tx.attempt;
        }
        authorize(actor, tx.mandate, input, tx.now);
        tx.attempt = newAttempt(input, tx.mandate, tx.now);
        tx.mandate.reservedMinor = (
          BigInt(tx.mandate.reservedMinor) + BigInt(input.amountMinor)
        ).toString();
        tx.audit.push({ action: "BUDGET_RESERVED", attemptId: tx.attempt.id });
        return tx.attempt;
      },
    );
  }
}
