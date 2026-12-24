import MomentFirm from "../../../models/MomentFirm";

/** Returns the bare domain of a web address, or null if the text is not one. */
export const toDomain = (value: string): string | null => {
  const candidate = value.trim().replace(/^https?:\/\//i, "");
  if (!candidate || /[\s@]/.test(candidate)) return null;
  try {
    const host = new URL(`http://${candidate}`).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    return host.length <= 253 && /^([a-z0-9-]+\.)+([a-z]{2,}|xn--[a-z0-9-]+)$/.test(host) ? host : null;
  } catch {
    return null;
  }
};

/**
 * Reads pasted text with one firm per line: "allianz.com", "Allianz, allianz.com",
 * or two spreadsheet columns. Lines without a web address are returned as invalid.
 */
export const parseFirms = (input: string) => {
  const firms = new Map<string, string | null>();
  const invalid: string[] = [];
  for (const line of input.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const cells = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, "")).filter(Boolean);
    const domains = cells.map(toDomain).filter((d): d is string => d !== null);
    if (!domains.length) {
      invalid.push(line.slice(0, 200));
      continue;
    }
    // A name belongs to the line's only domain; it says nothing about several.
    const name = domains.length === 1 ? cells.find((cell) => !toDomain(cell))?.slice(0, 255) ?? null : null;
    for (const domain of domains) firms.set(domain, name ?? firms.get(domain) ?? null);
  }
  return { firms: [...firms].map(([domain, name]) => ({ domain, name })), invalid };
};

export type FirmLists = { watch: string[]; hide: string[] };

export const getFirmLists = async (userId: string): Promise<FirmLists> => {
  const firms = await MomentFirm.findAll({ where: { user_id: userId }, attributes: ["domain", "kind"] });
  const of = (kind: string) => firms.filter((f) => f.kind === kind).map((f) => f.domain);
  return { watch: of("watch"), hide: of("hide") };
};
