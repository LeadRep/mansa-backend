export const isFullenrichPhoneEnrichmentDisabled = () =>
  process.env.FULLENRICH_DISABLE_PHONE_ENRICHMENT?.trim().toLowerCase() === "true";
