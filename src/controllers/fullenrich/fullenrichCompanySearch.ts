import Companies from "../../models/Companies";
import { fullenrichService } from "../../utils/http/services/fullenrichService";

type Filters = {
  search: string;
  industry: string;
  city: string;
  country: string;
  minEmployees: number;
  maxEmployees: number;
  minRevenue: number;
  maxRevenue: number;
};

type Company = {
  id: string;
  name?: string;
  domain?: string;
  website?: string;
  description?: string;
  year_founded?: number;
  headcount?: number;
  industry?: { main_industry?: string };
  locations?: { headquarters?: { city?: string; region?: string; country?: string } };
  social_profiles?: { professional_network?: { url?: string } };
  logo_url?: string;
  revenue?: { range?: string };
};

const REVENUE_RANGES: Array<[string, number, number]> = [
  ["<$1M", 0, 1_000_000],
  ["$1M-$10M", 1_000_000, 10_000_000],
  ["$10M-$50M", 10_000_000, 50_000_000],
  ["$50M-$100M", 50_000_000, 100_000_000],
  ["$100M-$500M", 100_000_000, 500_000_000],
  ["$500M-$1B", 500_000_000, 1_000_000_000],
  [">$1B", 1_000_000_000, Infinity],
];

const stringFilter = (value: string) => [{ value, exact_match: false, exclude: false }];

export const buildFullenrichCompanyPayload = (filters: Filters, limit: number, offset: number) => {
  const { search, industry, city, country, minEmployees, maxEmployees, minRevenue, maxRevenue } = filters;
  const payload: Record<string, unknown> = { limit, offset };
  if (search) payload.names = stringFilter(search);
  if (industry) payload.industries = stringFilter(industry);
  if (city || country) payload.headquarters_locations = stringFilter([city, country].filter(Boolean).join(", "));
  if (Number.isFinite(minEmployees) || Number.isFinite(maxEmployees)) {
    payload.headcounts = [{
      ...(Number.isFinite(minEmployees) ? { min: minEmployees } : {}),
      ...(Number.isFinite(maxEmployees) ? { max: maxEmployees } : {}),
      exclude: false,
    }];
  }
  if (Number.isFinite(minRevenue) || Number.isFinite(maxRevenue)) {
    payload.revenue_ranges = REVENUE_RANGES
      .filter(([, min, max]) =>
        (!Number.isFinite(minRevenue) || max >= minRevenue) &&
        (!Number.isFinite(maxRevenue) || min <= maxRevenue))
      .map(([value]) => ({ value, exclude: false }));
  }
  return payload;
};

export const searchFullenrichCompanies = async (filters: Filters, limit: number, offset: number) => {
  const response = await fullenrichService.searchCompanies<{
    companies?: Company[];
    metadata?: { total?: number };
  }>(buildFullenrichCompanyPayload(filters, limit, offset));
  if (!Array.isArray(response.data?.companies) ||
      response.data.companies.some((company) => !company || typeof company.id !== "string" || !company.id)) {
    throw new Error("FullEnrich returned an invalid company search response.");
  }
  if (new Set(response.data.companies.map((company) => company.id)).size !== response.data.companies.length) {
    throw new Error("FullEnrich returned duplicate company IDs.");
  }
  const total = response.data.metadata?.total;
  if (typeof total !== "number" || !Number.isFinite(total) || total < 0) {
    throw new Error("FullEnrich returned an invalid company search total.");
  }

  const companies = await Promise.all(response.data.companies.map(async (company) => {
    const headquarters = company.locations?.headquarters;
    const [saved] = await Companies.findOrCreate({
      where: { fullenrich_id: company.id },
      defaults: {
        fullenrich_id: company.id,
        name: company.name || "",
        primary_domain: company.domain || null,
        website_url: company.website || null,
        short_description: company.description || null,
        founded_year: company.year_founded || null,
        estimated_num_employees: company.headcount || null,
        industry: company.industry?.main_industry || null,
        city: headquarters?.city || null,
        state: headquarters?.region || null,
        country: headquarters?.country || null,
        linkedin_url: company.social_profiles?.professional_network?.url || null,
        logo_url: company.logo_url || null,
        organization_revenue_printed: company.revenue?.range || null,
      },
    });
    return saved;
  }));
  return { companies, total };
};
