import { CANONICAL_INDUSTRIES as FULLENRICH_INDUSTRIES } from "./fullenrichIndustries";

export type FullenrichHeadcountFilter = {
  min: number;
  max?: number;
  exclude: false;
};

const normalizeKey = (value: unknown): string => {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
};

export const CANONICAL_INDUSTRIES = [
  "Import & Export",
  "Think Tanks",
  "Environmental Services",
  "Architecture and Planning",
  "Staffing and Recruiting",
  "Legal Services",
  "IT Services and IT Consulting",
  "Insurance",
  "Non-profit Organizations",
  "Venture Capital and Private Equity Principals",
  "Primary and Secondary Education",
  "Software Development",
  "Research Services",
  "Law Practice",
  "Real Estate",
  "Mental Health Care",
  "Real Estate Agents and Brokers",
  "Health and Human Services",
  "Hospitals and Health Care",
  "Marketing Services",
  "Financial Services",
  "Advertising Services",
  "Education Management",
  "Information Technology & Services",
  "Media Production",
  "Public Safety",
  "Business Consulting and Services",
  "Oil and Gas",
  "Strategic Management Services",
  "Technology, Information and Internet",
  "Wholesale Building Materials",
  "Sporting Goods Manufacturing",
  "Motor Vehicle Manufacturing",
  "Security and Investigations",
  "Apparel Manufacturing",
  "Construction",
  "Biotechnology Research",
  "Veterinary Services",
  "Utilities",
  "Engineering Services",
  "Professional Training and Coaching",
  "Performing Arts",
  "Technology, Information and Media",
  "Human Resources Services",
  "Higher Education",
  "Building Construction",
  "Industrial Machinery Manufacturing",
  "Government Administration",
  "Facilities Services",
  "Food and Beverage Services",
  "Manufacturing",
  "Health, Wellness & Fitness",
  "Medical Practices",
  "Machinery Manufacturing",
  "Retail",
  "Computer and Network Security",
  "Automotive",
  "Translation and Localization",
  "Consumer Goods",
  "Photography",
  "Information Services",
  "Apparel & Fashion",
  "Truck Transportation",
  "Public Relations and Communications Services",
  "Education Administration Programs",
  "Design Services",
  "Pharmaceutical Manufacturing",
  "Restaurants",
  "Textile Manufacturing",
  "Freight and Package Transportation",
  "Food & Beverages",
  "Mining",
  "Furniture and Home Furnishings Manufacturing",
  "Capital Markets",
  "Banking",
  "Telecommunications",
  "Mechanical Or Industrial Engineering",
  "Human Resources",
  "International Affairs",
  "Entertainment Providers",
  "Holding Companies",
  "Civil Engineering",
  "Interior Design",
  "Political Organizations",
  "Plastics Manufacturing",
  "Medical Device",
  "Investment Management",
  "Investment Banking",
  "Renewable Energy Power Generation",
  "Renewable Energy Equipment Manufacturing",
  "Solar Electric Power Generation",
  "Wind Electric Power Generation",
  "Oil and Coal Product Manufacturing",
  "Oil Extraction",
  "Natural Gas Extraction",
  "Natural Gas Distribution",
  "Electric Power Generation",
  "Hydroelectric Power Generation",
  "Fossil Fuel Electric Power Generation",
  "Semiconductors",
  "Insurance Agencies and Brokerages",
  "Insurance Carriers",
  "Funds and Trusts",
  "Credit Intermediation",
  "Securities and Commodity Exchanges",
  "Loan Brokers",
  "Personal Care Services",
  "Accounting",
  "Market Research",
  "Executive Search Services",
  "Alternative Dispute Resolution",
  "Chiropractors",
  "Outpatient Care Centers",
  "Physicians",
  "Pharmacy",
  "Hospital & Health Care",
] as const;

const canonicalByKey = new Map(
  FULLENRICH_INDUSTRIES.map((industry) => [normalizeKey(industry), industry])
);

const INDUSTRY_ALIASES: Record<string, string[]> = {
  "asset management": ["Investment Management"],
  "finance": ["Financial Services"],
  "financial services": ["Financial Services"],
  "fintech": ["Financial Services", "Software Development"],
  "banking": ["Banking"],
  "investment banking": ["Investment Banking"],
  "capital markets": ["Capital Markets"],
  "private equity": ["Venture Capital and Private Equity Principals"],
  "venture capital": ["Venture Capital and Private Equity Principals"],
  "private markets": ["Venture Capital and Private Equity Principals", "Investment Management"],
  "consulting": ["Business Consulting and Services", "Professional Services"],
  "management consulting": ["Business Consulting and Services", "Strategic Management Services"],
  "software": ["Software Development"],
  "saas": ["Software Development"],
  "technology": ["Technology, Information and Internet", "IT Services and IT Consulting"],
  "it": ["IT Services and IT Consulting", "Information Technology & Services"],
  "tech": ["Technology, Information and Internet"],
  "real estate": ["Real Estate"],
  "insurance": ["Insurance"],
  "healthcare": ["Hospitals and Health Care", "Health and Human Services"],
  "health care": ["Hospitals and Health Care", "Health and Human Services"],
  "hospital and health care": ["Hospitals and Health Care"],
  "pharmacy": ["Retail Pharmacies"],
  "medical": ["Medical Practices", "Medical Device"],
  "manufacturing": ["Manufacturing"],
  "industrial": ["Industrial Machinery Manufacturing"],
  "mining": ["Mining"],
  "energy": ["Oil and Gas", "Renewable Energy Power Generation"],
  "renewable energy": ["Renewable Energy Power Generation", "Renewable Energy Equipment Manufacturing"],
  "oil and gas": ["Oil and Gas"],
  "legal": ["Legal Services", "Law Practice"],
  "education": ["Education", "Education Management"],
  "retail": ["Retail"],
  "hospitality": ["Hospitality"],
  "travel": ["Travel Arrangements"],
  "marketing": ["Marketing Services"],
  "advertising": ["Advertising Services"],
};

export const splitIndustryValues = (value: unknown): string[] => {
  const rawValues = Array.isArray(value) ? value : [value];
  const result: string[] = [];

  for (const rawValue of rawValues) {
    if (typeof rawValue !== "string") continue;
    const trimmedValue = rawValue.trim();
    const isCanonicalValue = canonicalByKey.has(normalizeKey(trimmedValue));
    const candidates = (isCanonicalValue ? [trimmedValue] : trimmedValue.split(/[,;\n|]+/))
      .map((candidate) => candidate.trim())
      .filter(Boolean);

    for (const candidate of candidates) {
      if (!result.includes(candidate)) result.push(candidate);
    }
  }

  return result;
};

export const resolveFullenrichIndustries = (value: unknown): string[] => {
  const resolved = new Set<string>();

  for (const industry of splitIndustryValues(value)) {
    const key = normalizeKey(industry);

    const canonical = canonicalByKey.get(key);
    if (canonical) {
      resolved.add(canonical);
      continue;
    }

    const aliases = INDUSTRY_ALIASES[key];
    if (aliases) {
      for (const alias of aliases) {
        const canonicalAlias = canonicalByKey.get(normalizeKey(alias));
        if (canonicalAlias) resolved.add(canonicalAlias);
      }
    }
  }

  return [...resolved];
};

export const normalizeFullenrichCompanySize = (
  value: unknown
): FullenrichHeadcountFilter[] => {
  const rawValues = Array.isArray(value) ? value : [value];
  const result: FullenrichHeadcountFilter[] = [];
  const seen = new Set<string>();

  const ranges: Record<string, FullenrichHeadcountFilter> = {
    "1 10": { min: 1, max: 10, exclude: false },
    "11 50": { min: 11, max: 50, exclude: false },
    "51 200": { min: 51, max: 200, exclude: false },
    "201 500": { min: 201, max: 500, exclude: false },
    "501 1000": { min: 501, max: 1000, exclude: false },
    "1001 5000": { min: 1001, max: 5000, exclude: false },
    "5001 10000": { min: 5001, max: 10000, exclude: false },
    "10001": { min: 10001, exclude: false },
  };

  for (const rawValue of rawValues) {
    if (typeof rawValue !== "string") continue;

    const candidates = rawValue
      .split(/[;\n|]+/)
      .map((candidate) => candidate.trim())
      .filter(Boolean);

    for (const candidate of candidates) {
      const compact = candidate
        .replace(/employees?/gi, "")
        .replace(/,/g, "")
        .replace(/\s+/g, "")
        .trim()
        .toLowerCase();

      let key: string | null = null;
      if (/^1-10$/.test(compact)) key = "1 10";
      if (/^11-50$/.test(compact)) key = "11 50";
      if (/^51-200$/.test(compact)) key = "51 200";
      if (/^201-500$/.test(compact)) key = "201 500";
      if (/^501-1000$/.test(compact)) key = "501 1000";
      if (/^1001-5000$/.test(compact)) key = "1001 5000";
      if (/^5001-10000$/.test(compact)) key = "5001 10000";
      if (/^10001\+$/.test(compact) || /^10000\+$/.test(compact)) key = "10001";

      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push(ranges[key]);
    }
  }

  return result;
};
