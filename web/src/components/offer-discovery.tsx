"use client";
import { useEffect, useState } from "react";
import {
  formatResearchBudget,
  conciseResearchDescription,
  safeExternalOfferUrl,
  type IncompleteComparison,
  type OfferDiscoveryResult,
} from "../lib/offer-discovery";
import { Badge } from "./glass";
import {
  ConcordiumSettleControl,
  fetchConcordiumAudit,
  shortConcordium,
} from "./concordium-settle";
import { isRelevantPurchasingSource } from "../lib/research-relevance";

const reasonLabels: Record<string, string> = {
  PROVIDER_IDENTITY_UNVERIFIED:
    "Provider identity needs independent corroboration",
  APPROVED_MERCHANT_REQUIRED: "The request requires an approved merchant",
  GROUNDED_SOURCE_NOT_LINKED: "No retrieved offer source matched the citation",
  CONFLICTING_PRICE_EVIDENCE: "Price evidence conflicts or is ambiguous",
  PRICE_OR_CURRENCY_UNKNOWN: "Price or currency lacks matching evidence",
  CURRENCY_MISMATCH: "Outside this USD comparison",
  RESEARCH_BUDGET_EXCEEDED: "Above the research budget",
  BILLING_TERMS_UNKNOWN: "Billing period could not be established",
  BILLING_PERIOD_MISMATCH: "Different billing period from the request",
  DELIVERY_SLA_UNKNOWN: "Requested delivery timing lacks evidence",
  OBJECTIVE_MISMATCH: "Exceeds requested delivery time",
};

const billingModelLabels = {
  subscription: "Fixed subscription",
  "prepaid-credits": "Prepaid credits",
  "usage-based": "Usage-based (pay-as-you-go)",
} as const;

const suitability = {
  matches: "Matches requirements",
  "needs-evidence": "More evidence needed",
  "does-not-match": "Does not match",
} as const;

const partialCategoryLabels = {
  pricing: "Pricing page excerpt",
  docs: "API & billing docs",
  web: "Unverified web excerpt",
} as const;

const officialProviderKindLabels = {
  pricing: "Official pricing documentation · research only",
  docs: "Official developer documentation · research only",
  "official-site": "Official vendor website · research only",
} as const;

export function IncompleteOfferComparison({
  result,
}: {
  result: IncompleteComparison;
}) {
  const retrievedItems = (result.results ?? [])
    .filter((item) =>
      isRelevantPurchasingSource(item, result.instruction ?? ""),
    )
    .flatMap((item) => {
      const safeUrl = safeExternalOfferUrl(item.url);
      return safeUrl ? [{ ...item, url: safeUrl }] : [];
    });

  return (
    <section className="offer-research" aria-label="Comparison incomplete">
      <header className="offer-research-meta">
        <strong>Comparison incomplete</strong>
        <p>
          {result.reason === "timeout"
            ? "Earmark AI ran out of time to compare offers."
            : "Earmark AI couldn’t complete the offer comparison right now."}{" "}
          {retrievedItems.length
            ? "Relevant sources are preserved below. Confirm pricing and terms on the merchant site."
            : "No relevant product or pricing sources could be preserved for this request. Try a more specific product or service."}
        </p>
      </header>
      <div className="offer-research-sources">
        <ul
          className="offer-research-list"
          aria-label="Preserved research sources"
        >
          {retrievedItems.map((item) => {
            const label =
              partialCategoryLabels[item.category ?? "web"] ??
              partialCategoryLabels.web;
            return (
              <li key={item.url} className="offer-research-card">
                <div className="norway-card-heading">
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                  >
                    {item.title}
                  </a>
                  {item.providerVerified ? (
                    <Badge tone="info">Verified official provider</Badge>
                  ) : (
                    <Badge tone="warning">{label}</Badge>
                  )}
                </div>
                <small className="offer-research-reasons">
                  {item.url.replace(/^https:\/\//, "")}
                </small>
                {conciseResearchDescription(item.snippet) ? (
                  <p>{conciseResearchDescription(item.snippet)}</p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
      {retrievedItems.length > 0 && (
        <section
          className="offer-research-unknowns"
          aria-label="What remains unknown"
        >
          <strong>What remains unknown</strong>
          <ul>
            <li>
              Exact plan pricing, currency, billing period, and budget fit still
              require confirmation on the merchant site.
            </li>
            <li>
              Plan availability, API quotas, and SLA or delivery terms are
              unverified.
            </li>
            <li>
              External merchants are research-only until an x402 endpoint is
              available.
            </li>
          </ul>
        </section>
      )}
    </section>
  );
}

export function OfferDiscovery({
  result,
  researchBudgetMinor = null,
  onSettled,
  onBlocked,
}: {
  result: OfferDiscoveryResult;
  researchBudgetMinor?: number | null;
  onSettled?: () => void;
  onBlocked?: (errorCode: string, amountMinor: string) => void;
}) {
  const [concordiumAgentId, setConcordiumAgentId] = useState("");
  useEffect(() => {
    void fetchConcordiumAudit().then((snapshot) => {
      if (snapshot?.concordiumAgentId) {
        setConcordiumAgentId(snapshot.concordiumAgentId);
      }
    });
  }, []);

  const nativeToolOffers = result.x402Tools ?? [];
  const x402Offset =
    (result.nativeX402Offer ? 1 : 0) + nativeToolOffers.length;
  const displayedOffers = [
    ...(result.nativeX402Offer ? [result.nativeX402Offer] : []),
    ...nativeToolOffers,
    ...result.offers,
  ];
  const offerDomains = new Set(
    result.offers.flatMap((offer) => {
      const urls = [
        ...(offer.officialMerchantUrl ? [offer.officialMerchantUrl] : []),
        ...(offer.pricing.sourceUrl ? [offer.pricing.sourceUrl] : []),
      ];
      return urls.flatMap((raw) => {
        const safe = safeExternalOfferUrl(raw);
        if (!safe) return [];
        const host = new URL(safe).hostname.toLowerCase().replace(/^www\./, "");
        return [host];
      });
    }),
  );
  const verifiedProviders = (result.officialProviders ?? []).flatMap(
    (provider) => {
      const safeUrl = safeExternalOfferUrl(provider.url);
      if (!safeUrl) return [];
      const host = new URL(safeUrl).hostname
        .toLowerCase()
        .replace(/^www\./, "");
      const coveredByOffer =
        result.offers.length > 0 &&
        [...offerDomains].some(
          (d) =>
            d === provider.domain ||
            d.endsWith(`.${provider.domain}`) ||
            d === host,
        );
      if (coveredByOffer) return [];
      return [{ ...provider, safeUrl }];
    },
  );
  const providerCandidates = (result.providerCandidates ?? []).flatMap(
    (provider) => {
      const safeUrl = safeExternalOfferUrl(provider.url);
      return safeUrl ? [{ ...provider, safeUrl }] : [];
    },
  );

  return (
    <section className="offer-research" aria-label="Online offer research">
      <header className="offer-research-meta">
        <strong>
          {result.source === "OFFLINE_SEARCH_FIXTURE"
            ? "Offline search fixture · no live research"
            : "Earmark AI · online research"}
        </strong>
        <p className="micro">
          Concordium x402 endpoints settle directly on Testnet; external
          merchant sites are research-only.
        </p>
        {researchBudgetMinor !== null && (
          <p className="offer-research-budget">
            Research budget{" "}
            <strong>{formatResearchBudget(researchBudgetMinor)}</strong>
          </p>
        )}
        <p>
          Evidence retrieved{" "}
          <time dateTime={result.retrievedAt}>{result.retrievedAt}</time>.
          Confirm current terms on the merchant site.
        </p>
        {result.offers.length > 0 && result.reviewRecommendation === null && (
          <p>
            No comparable offer had enough evidence to recommend for review.
          </p>
        )}
      </header>
      {verifiedProviders.length > 0 && (
        <section
          className="offer-research-providers"
          aria-label="Verified official providers"
        >
          <strong>Verified official providers</strong>
          <ul
            className="offer-research-list"
            aria-label="Verified official provider websites"
          >
            {verifiedProviders.map((provider) => {
              const billingLabel =
                provider.billingModel !== "unknown"
                  ? billingModelLabels[provider.billingModel]
                  : null;
              const priceLabel =
                provider.pricingStatus === "conflicting"
                  ? "Unknown · conflicting evidence"
                  : "Unknown";
              return (
                <li
                  key={provider.id}
                  className="chat-proposal offer-research-card"
                >
                  <div className="norway-card-heading">
                    <div>
                      <h4>{provider.provider}</h4>
                      <p>
                        {conciseResearchDescription(
                          provider.service ?? provider.title,
                        )}
                      </p>
                      <span className="offer-research-reasons">
                        {provider.domain}
                      </span>
                    </div>
                    <Badge tone="info">
                      {officialProviderKindLabels[provider.kind]}
                    </Badge>
                  </div>
                  <p>
                    <a
                      href={provider.safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      referrerPolicy="no-referrer"
                    >
                      {conciseResearchDescription(provider.title)}
                    </a>{" "}
                    · Research link only (not a checkout destination)
                  </p>
                  <p className="offer-research-payment">
                    Price: {priceLabel} · Billing model:{" "}
                    {billingLabel ?? "Unknown"}
                  </p>
                  {provider.verificationSources?.map((url) => {
                    const safe = safeExternalOfferUrl(url);
                    return safe ? (
                      <a
                        key={safe}
                        href={safe}
                        target="_blank"
                        rel="noopener noreferrer"
                        referrerPolicy="no-referrer"
                      >
                        Identity reference
                      </a>
                    ) : null;
                  })}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {providerCandidates.length > 0 && (
        <section
          className="offer-research-providers"
          aria-label="Provider research links"
        >
          <strong>Provider research links · identity unverified</strong>
          <p>
            Relevant product documentation was found, but independent provider
            identity or requested origin evidence is incomplete.
          </p>
          <ul className="offer-research-list">
            {providerCandidates.map((provider) => (
              <li key={provider.id} className="offer-research-card">
                <h4>{provider.provider}</h4>
                <a
                  href={provider.safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                >
                  {conciseResearchDescription(
                    provider.service ?? provider.title,
                  )}
                </a>
                <p>
                  Price: Unknown · Billing model:{" "}
                  {provider.billingModel === "unknown"
                    ? "Unknown"
                    : billingModelLabels[provider.billingModel]}
                </p>
                <p>Research link only (not a checkout destination)</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ul
        className="offer-research-list"
        aria-label="Discovered offer comparison"
      >
        {displayedOffers.map((offer, index) => {
          const citedUrls = offer.sources.flatMap((source) => {
            if (!source.cited) return [];
            const safe = safeExternalOfferUrl(source.url);
            return safe ? [safe] : [];
          });
          const safePricingUrl = offer.pricing.sourceUrl
            ? safeExternalOfferUrl(offer.pricing.sourceUrl)
            : null;
          const planUrl = safeExternalOfferUrl(offer.officialMerchantUrl ?? "");
          const featureClaims =
            offer.features?.filter(({ sourceUrl }) =>
              citedUrls.includes(sourceUrl),
            ) ?? [];
          const billingEvidence =
            offer.billingEvidence &&
            citedUrls.includes(offer.billingEvidence.sourceUrl)
              ? offer.billingEvidence
              : null;
          const billingPeriod =
            offer.pricing.period ?? billingEvidence?.period ?? "Unknown";
          const pricingDetails =
            offer.pricingDetails &&
            citedUrls.includes(
              safeExternalOfferUrl(offer.pricingDetails.sourceUrl) ?? "",
            )
              ? offer.pricingDetails
              : null;
          const billingModelLabel = pricingDetails
            ? billingModelLabels[pricingDetails.billingModel]
            : null;
          const researchReasons = offer.policy.reasons.flatMap((reason) => {
            if (reason === "BILLING_TERMS_UNKNOWN" && billingEvidence)
              return [];
            if (
              reason === "PAYPAL_ACCEPTANCE_UNVERIFIED" ||
              reason === "PAYPAL_NOT_LISTED"
            )
              return [];
            return Object.hasOwn(reasonLabels, reason)
              ? [reasonLabels[reason]]
              : [];
          });
          const x402Ready =
            offer.concordiumX402?.enabled === true &&
            offer.reviewFit === "matches";
          const listedPrice =
            offer.pricing.status === "source-matched" &&
            offer.priceMinor !== null &&
            offer.currency &&
            (x402Ready || (safePricingUrl && citedUrls.includes(safePricingUrl)))
              ? `${(Number(offer.priceMinor) / 100).toFixed(2)} ${offer.currency}`
              : null;
          const unitPricingSummary = pricingDetails?.unitPrices.length
            ? pricingDetails.unitPrices
                .map(
                  (entry) =>
                    `${entry.label}: ${entry.amount} ${entry.currency} per ${entry.unit}`,
                )
                .join(" · ")
            : null;

          return (
            <li key={offer.id} className="chat-proposal offer-research-card">
              <div className="norway-card-heading">
                <div>
                  <h4>{offer.provider}</h4>
                  <p>{offer.service}</p>
                </div>
                <div className="norway-card-heading">
                  {x402Ready ? (
                    <>
                      <Badge tone="success">Concordium x402 Ready</Badge>
                      {offer.concordiumX402?.category && (
                        <Badge tone="info">{offer.concordiumX402.category}</Badge>
                      )}
                      {concordiumAgentId && (
                        <Badge tone="info">
                          CIS-8004 · {shortConcordium(concordiumAgentId, 8, 6)}
                        </Badge>
                      )}
                    </>
                  ) : (
                    <Badge
                      tone={
                        offer.reviewFit === "does-not-match"
                          ? "warning"
                          : "info"
                      }
                    >
                      {suitability[offer.reviewFit]}
                    </Badge>
                  )}
                </div>
              </div>
              {offer.providerVerification === "unverified" && (
                <p>Provider identity unverified · source claims only</p>
              )}
              {!x402Ready &&
                result.reviewRecommendation === index - x402Offset && (
                  <p className="offer-research-recommendation">
                    Recommended for review
                  </p>
                )}
              <div className="offer-research-terms">
                {pricingDetails ? (
                  <>
                    <p className="offer-research-price">
                      Unit pricing:{" "}
                      <strong className="offer-research-amount">
                        {unitPricingSummary ?? "Unknown"}
                      </strong>
                      {" · "}Source-matched
                    </p>
                    <p>
                      Billing model: {billingModelLabel}
                      {pricingDetails.billingTerms
                        ? ` · Terms: ${conciseResearchDescription(pricingDetails.billingTerms)}`
                        : ""}
                    </p>
                    {(pricingDetails.modelName ||
                      pricingDetails.region ||
                      pricingDetails.currency) && (
                      <p>
                        {pricingDetails.modelName
                          ? `${offer.providerVerification === "corroborated" ? "Verified" : "Listed"} model: ${pricingDetails.modelName}`
                          : "Model: Unknown"}
                        {pricingDetails.region
                          ? ` · Region: ${pricingDetails.region}`
                          : ""}
                        {pricingDetails.currency
                          ? ` · Currency: ${pricingDetails.currency}`
                          : ""}
                      </p>
                    )}
                    {safePricingUrl && citedUrls.includes(safePricingUrl) && (
                      <p>
                        {offer.providerVerification === "unverified"
                          ? "Pricing documentation"
                          : "Official pricing documentation"}{" "}
                        (research only · not checkout):{" "}
                        <a
                          href={safePricingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          referrerPolicy="no-referrer"
                        >
                          {new URL(safePricingUrl).hostname}
                          {new URL(safePricingUrl).pathname}
                        </a>
                      </p>
                    )}
                  </>
                ) : (
                  <>
                    <p className="offer-research-price">
                      Listed price:{" "}
                      {listedPrice ? (
                        <>
                          <strong className="offer-research-amount">
                            {listedPrice}
                          </strong>
                          {" · "}Source-matched
                        </>
                      ) : offer.pricing.status === "conflicting" ? (
                        "Unknown · conflicting evidence"
                      ) : (
                        "Unknown"
                      )}
                    </p>
                    <p>
                      Billing model:{" "}
                      {billingPeriod === "Unknown"
                        ? "Unknown"
                        : billingPeriod === "one-time"
                          ? "One-time"
                          : "Fixed subscription"}
                    </p>
                    <p>Billing period: {billingPeriod}</p>
                  </>
                )}
              </div>
              {!pricingDetails && planUrl && citedUrls.includes(planUrl) && (
                <p>
                  <a
                    href={planUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                  >
                    Official product/pricing page
                  </a>
                </p>
              )}
              <div className="offer-research-facts">
                <p>
                  Features:{" "}
                  {featureClaims.length
                    ? conciseResearchDescription(
                        featureClaims.map(({ text }) => text).join(" · "),
                      )
                    : "Unknown"}
                </p>
              </div>
              <p className="offer-research-payment">
                Availability:{" "}
                {offer.availability
                  ? `${offer.availability} (reported)`
                  : "Unknown"}{" "}
                · Delivery:{" "}
                {offer.delivery ? `${offer.delivery} (reported)` : "Unknown"} ·
                SLA:{" "}
                {offer.slaMinutes === null
                  ? "unknown"
                  : `${offer.slaMinutes} minutes (claimed)`}
              </p>
              {offer.concordiumX402 ? (
                <p>
                  x402 endpoint: <code>{offer.concordiumX402.endpoint}</code> ·{" "}
                  {offer.concordiumX402.amountMicroCcd} microCCD (
                  {offer.concordiumX402.asset} · sponsored gas)
                </p>
              ) : citedUrls.length > 0 ? (
                <details className="offer-research-sources">
                  <summary className="offer-research-source-toggle">
                    Sources ({citedUrls.length})
                  </summary>
                  <ul aria-label={`${offer.provider} sources`}>
                    {citedUrls.map((sourceUrl, sourceIndex) => (
                      <li key={sourceUrl}>
                        <a
                          href={sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          referrerPolicy="no-referrer"
                        >
                          {sourceUrl === safePricingUrl
                            ? "Pricing evidence"
                            : sourceUrl === billingEvidence?.sourceUrl ||
                                featureClaims.some(
                                  (claim) => claim.sourceUrl === sourceUrl,
                                )
                              ? "Plan details evidence"
                              : `Source ${sourceIndex + 1}`}{" "}
                          · {new URL(sourceUrl).hostname}
                        </a>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : (
                <p>No matching source citation.</p>
              )}
              {researchReasons.length > 0 && (
                <p className="offer-research-reasons">
                  {researchReasons.join(" · ")}
                </p>
              )}
              {x402Ready && offer.concordiumX402 ? (
                <ConcordiumSettleControl
                  amountMinor={offer.concordiumX402.amountMicroCcd}
                  {...(offer.concordiumX402.toolId
                    ? { toolId: offer.concordiumX402.toolId }
                    : {})}
                  {...(offer.concordiumX402.category
                    ? { category: offer.concordiumX402.category }
                    : {})}
                  {...(onSettled ? { onSettled } : {})}
                  {...(onBlocked ? { onBlocked } : {})}
                />
              ) : (
                <p className="micro">
                  External merchant · research only (no Concordium x402
                  endpoint).
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {result.offers.length === 0 &&
        verifiedProviders.length === 0 &&
        providerCandidates.length === 0 && (
          <p>No suitable first-party provider was verified for this request.</p>
        )}
      {result.offers.length === 0 && verifiedProviders.length > 0 && (
        <p>
          Structured offer comparison could not extract full tier pricing from
          the retrieved snippets. Confirm current pricing on the verified
          official provider links above.
        </p>
      )}
      {result.searchSuggestions && (
        <iframe
          title="Earmark AI search suggestions"
          sandbox="allow-popups"
          referrerPolicy="no-referrer"
          style={{ width: "100%", border: 0 }}
          srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: https://www.gstatic.com; base-uri 'none'; form-action 'none'">${result.searchSuggestions}`}
        />
      )}
    </section>
  );
}
