import { toDomain } from "../moments/firms";
import type { FirmType } from "./types";

/** Lower case, without accents or punctuation. Legal forms stay: "X GmbH" and "X SE" are two firms. */
export const nameKey = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[.'’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\blimited\b/g, "ltd")
    .replace(/\bincorporated\b/g, "inc")
    .replace(/\bcorporation\b/g, "corp")
    .trim();

const countryKey = (name: string) => nameKey(name).replace(/\bthe\b/g, "").replace(/\s+/g, " ").trim();

const COUNTRY_ALIASES: Record<string, string> = {
  "korea south": "KR", "taiwan republic of china": "TW", "czech republic": "CZ", turkey: "TR", "hong kong": "HK",
  macau: "MO", russia: "RU", "saint lucia": "LC", "virgin islands british": "VG", "virgin islands us": "VI", usa: "US", uk: "GB",
};

const countryCodes = (() => {
  const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
  const codes = new Map<string, string>();
  const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
  for (const a of letters) {
    for (const b of letters) {
      const code = a + b;
      const name = names.of(code);
      // Old codes such as UK, DD or FX share the name of a current country.
      if (name && Intl.getCanonicalLocales(`und-${code}`)[0] === `und-${code}`) codes.set(countryKey(name), code);
    }
  }
  for (const [name, code] of Object.entries(COUNTRY_ALIASES)) codes.set(name, code);
  return codes;
})();

/** Accepts an English country name or a two-letter code. */
export const toCountryCode = (value: string | null | undefined): string | null => {
  const text = value?.trim();
  if (!text) return null;
  const byName = countryCodes.get(countryKey(text));
  if (byName) return byName;
  const code = text.toUpperCase();
  return [...countryCodes.values()].includes(code) ? code : null;
};

/** Sites where a firm only has a page, so the address does not identify it. */
const SHARED_SITES = new RegExp(`(^|\\.)(${[
  "linkedin.com", "facebook.com", "fb.com", "twitter.com", "x.com", "t.co", "instagram.com", "instragram.com", "threads.net", "threads.com",
  "tiktok.com", "youtube.com", "youtu.be", "vimeo.com", "pinterest.com", "reddit.com", "bsky.app", "medium.com", "substack.com", "qq.com",
  "spotify.com", "soundcloud.com", "podbean.com", "buzzsprout.com", "apple.com", "google.com", "amazon.com", "gmail.com",
  "yelp.com", "nextdoor.com", "alignable.com", "glassdoor.com", "indeed.com", "bbb.org", "wikipedia.org", "linktr.ee", "calendly.com",
  "crunchbase.com", "angel.co", "wellfound.com", "seekingalpha.com", "smartasset.com", "wixsite.com",
  "feeonlynetwork.com", "napfa.org", "letsmakeaplan.org", "plannersearch.org", "xyplanningnetwork.com",
].map((site) => site.replace(/\./g, "\\.")).join("|")})$`);

export const firmWebsite = (values: (string | null | undefined)[]): { website: string; domain: string } | null => {
  for (const value of values) {
    const text = value?.trim();
    const domain = text ? toDomain(text) : null;
    if (!text || !domain || SHARED_SITES.test(domain)) continue;
    return { website: /^https?:\/\//i.test(text) ? text : `https://${text}`, domain };
  }
  return null;
};

/** Mistyped codes are dropped: the check digits (ISO 7064) must be right. */
export const toLei = (value: string | null | undefined): string | null => {
  const lei = value?.trim().toUpperCase() ?? "";
  if (!/^[A-Z0-9]{18}[0-9]{2}$/.test(lei)) return null;
  const digits = [...lei].map((character) => parseInt(character, 36)).join("");
  return BigInt(digits) % BigInt(97) === BigInt(1) ? lei : null;
};

const NAME_HINTS: [RegExp, FirmType][] = [
  [/\bfamily office\b/, "family_office"],
  [/\bwealth\b|\bpatrimoine\b|\bvermogensverwaltung\b/, "wealth_manager"],
  [/\bprivate equity\b|\bventures?\b|\bcapital risque\b/, "private_equity"],
  [/\bhedge fund\b/, "hedge_fund"],
  [/\binsurance (brokers?|agency)\b|\bversicherungsmakler\b/, "insurance_broker"],
];

/** Adds the types that the firm's own name states. */
export const withNameTypes = (name: string, types: FirmType[]): FirmType[] => {
  const key = nameKey(name);
  const hinted = NAME_HINTS.filter(([pattern]) => pattern.test(key)).map(([, type]) => type);
  return [...new Set([...types, ...hinted])].sort();
};
