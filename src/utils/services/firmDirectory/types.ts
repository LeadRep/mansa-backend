export const FIRM_TYPES = [
  "asset_manager",
  "portfolio_manager",
  "wealth_manager",
  "financial_advisor",
  "family_office",
  "insurance_broker",
  "robo_advisor",
  /** Selects funds or outside managers for its clients. */
  "manager_selection",
  "hedge_fund",
  "private_equity",
  "pension_fund",
  "sovereign_wealth_fund",
  "broker_dealer",
  "trustee",
  "research_firm",
] as const;
export type FirmType = (typeof FIRM_TYPES)[number];

export interface FirmRecord {
  /** The register's own number. It must stay the same from one import to the next. */
  sourceId: string;
  name: string;
  /** ISO 3166 two-letter code. */
  country: string | null;
  city?: string | null;
  address?: string | null;
  website?: string | null;
  lei?: string | null;
  types: FirmType[];
  employees?: number | null;
  aumUsd?: number | null;
}

export interface LoadContext {
  /** Temporary folder, deleted after the import. */
  dir: string;
  /** A file downloaded by hand, for registers that refuse automated requests. */
  file?: string;
}

export interface FirmSource {
  key: string;
  label: string;
  /** False when the register only gives an activity code, not a licence. */
  regulated: boolean;
  /** When registers disagree, the lowest number wins. */
  priority: number;
  /**
   * True when two firms cannot share a name in one country of this register,
   * so that two entries with the same name are the same firm.
   */
  namesUnique: boolean;
  /** Fewer records than this means that the register's format changed. */
  minRecords: number;
  schedule: "weekly" | "monthly" | "manual";
  /** Returns only the firms currently listed. */
  load(context: LoadContext): Promise<FirmRecord[]>;
}
