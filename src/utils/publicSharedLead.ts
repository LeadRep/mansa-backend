// Shared links are public, so only fields the share page displays are returned.
// Never add owner_id or other internal identifiers here.
const PUBLIC_LEAD_FIELDS = [
  "id",
  "first_name",
  "last_name",
  "full_name",
  "title",
  "headline",
  "photo_url",
  "linkedin_url",
  "twitter_url",
  "email",
  "phone",
  "departments",
  "city",
  "state",
  "country",
  "category",
  "reason",
  "score",
  "fullenrich_managed",
] as const;

const PUBLIC_ORGANIZATION_FIELDS = [
  "name",
  "website_url",
  "phone",
  "industry",
  "estimated_num_employees",
  "country",
] as const;

const pick = (source: Record<string, any>, fields: readonly string[]) =>
  Object.fromEntries(
    fields.filter((field) => field in source).map((field) => [field, source[field]])
  );

export const toPublicSharedLead = (lead: Record<string, any>) => ({
  ...pick(lead, PUBLIC_LEAD_FIELDS),
  organization:
    lead.organization && typeof lead.organization === "object"
      ? pick(lead.organization, PUBLIC_ORGANIZATION_FIELDS)
      : null,
});
