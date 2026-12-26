import type { MomentAttributes } from "../../../models/Moment";
import { toDomain } from "./firms";

export type DetectedMove = Omit<
  MomentAttributes,
  "id" | "news_id" | "user_id" | "organization_id" | "status" | "draft_subject" | "draft_body" | "skip_reason" | "acted_at"
>;

const DAY_MS = 24 * 60 * 60 * 1000;
// Roles at one firm often have small gaps; longer ones mean the person left and returned.
const SAME_COMPANY_GAP_MS = 90 * DAY_MS;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

const time = (value: unknown): number | null => {
  const parsed = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isNaN(parsed) ? null : parsed;
};

const isSameCompany = (a: any, b: any): boolean => {
  if (a?.id && b?.id) return a.id === b.id;
  const nameA = text(a?.name)?.toLowerCase();
  return Boolean(nameA && nameA === text(b?.name)?.toLowerCase());
};

/** The person and their current job, or null when something needed is missing. */
export const readPerson = (person: any) => {
  const current = person?.employment?.current;
  const person_id = text(person?.id);
  const full_name = text(person?.full_name) ||
    text([person?.first_name, person?.last_name].filter(Boolean).join(" "));
  const title = text(current?.title);
  const company_name = text(current?.company?.name);
  if (!person_id || !full_name || !title || !company_name) return null;
  return {
    person_id,
    full_name,
    linkedin_url: text(person.social_profiles?.professional_network?.url),
    location: [person.location?.city, person.location?.country].map(text).filter(Boolean).join(", ") || null,
    title,
    company_name,
    company_domain: toDomain(text(current.company?.domain) ?? ""),
  };
};

/**
 * Turns a FullEnrich person into a move, using only dates in their job history.
 * Returns null when the current job has no start date inside the window.
 */
export const detectMove = (
  person: any,
  windowDays: number,
  now = new Date()
): DetectedMove | null => {
  const details = readPerson(person);
  const current = person?.employment?.current;
  const startedAt = time(current?.start_at);
  if (!details || startedAt === null) return null;
  if (startedAt > now.getTime() || now.getTime() - startedAt > windowDays * DAY_MS) return null;

  const history: any[] = Array.isArray(person.employment.all) ? person.employment.all : [];
  const earlier = history
    .map((job) => ({ job, start: time(job?.start_at), end: time(job?.end_at) }))
    .filter((entry): entry is { job: any; start: number; end: number | null } =>
      entry.start !== null && entry.start < startedAt)
    .sort((a, b) => (b.end ?? b.start) - (a.end ?? a.start));

  const sameCompany = earlier.find(({ job, end }) =>
    isSameCompany(job.company, current.company) &&
    (end === null || startedAt - end <= SAME_COMPANY_GAP_MS));
  // An old job still marked current is probably a side role, not the one they left.
  const previous = sameCompany ?? earlier.find(({ end }) => end !== null);

  return {
    ...details,
    type: sameCompany ? "new_role" : "new_company",
    previous_title: text(previous?.job.title),
    previous_company_name: text(previous?.job.company?.name),
    started_on: new Date(startedAt).toISOString().slice(0, 10),
    source: "fullenrich",
  };
};
