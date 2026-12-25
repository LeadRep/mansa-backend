const NAME = /full\s?enrich/gi;
const DASHBOARD_ADVICE = /Check (?:the dashboard|FullEnrich) for (?:Contact search|job) (\S+) before retrying/gi;

/** Customers must not see which data provider we use. Admin pages and logs keep the name. */
export const hideProviderName = <T extends string | null | undefined>(text: T): T =>
  (typeof text === "string"
    ? text
        .replace(DASHBOARD_ADVICE, "Contact support with reference $1 before retrying")
        .replace(NAME, (_name, position: number) => (position === 0 ? "Our data provider" : "our data provider"))
    : text) as T;
