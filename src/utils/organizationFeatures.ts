import OrganizationFeature from "../models/OrganizationFeature";

/**
 * Every feature that can be switched on or off for an organization.
 * To add one, add it here and guard its routes with requireFeature.
 */
export const FEATURES = {
  fullenrich: {
    name: "FullEnrich",
    description: "Lead search and contact enrichment. Uses FullEnrich credits.",
    default: true,
  },
  moments: {
    name: "Moments",
    description: "Job moves and fund news. Weekly scans use FullEnrich credits.",
    default: false,
  },
  investment_firms: {
    name: "Investment firms (beta)",
    description: "The worldwide investment firm directory.",
    default: false,
  },
  institutional_leads: {
    name: "Institutional leads",
    description: "The Investor Relations page, with exports.",
    default: false,
  },
  lead_actions: {
    name: "Lead sharing",
    description: "Select leads and share them with a link.",
    default: false,
  },
} as const;

export type Feature = keyof typeof FEATURES;

export const isFeature = (value: unknown): value is Feature =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(FEATURES, value);

/** Add to an Organizations query so `featuresOf` can read the switches. */
export const featureRowsInclude = {
  model: OrganizationFeature,
  as: "featureRows",
  attributes: ["organization_id", "feature", "enabled"],
  required: false,
};

/** The features that are on. The organization must be loaded with `featureRowsInclude`. */
export const featuresOf = (organization: any): Set<Feature> => {
  const saved = new Map<string, boolean>(
    (organization?.featureRows ?? []).map((row: any) => [row.feature, Boolean(row.enabled)])
  );
  return new Set(
    (Object.keys(FEATURES) as Feature[]).filter((key) => saved.get(key) ?? FEATURES[key].default)
  );
};

/** What the app needs to know about the features. */
export const featuresForClient = (features: Set<Feature>) => ({
  features: [...features],
  // Read by app versions from before the feature list. Remove once those are no longer in use.
  fullenrichModule: features.has("fullenrich"),
  momentsModule: features.has("moments"),
  investmentFirm: features.has("investment_firms"),
  imModule: features.has("institutional_leads"),
  shareLeads: features.has("lead_actions"),
});
