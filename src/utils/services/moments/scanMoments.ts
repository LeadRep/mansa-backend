import { Op, UniqueConstraintError } from "sequelize";
import { buildFullenrichSearchPayload } from "../../../controllers/fullenrich/fullenrichLeadGen";
import logger from "../../../logger";
import { CustomerPref } from "../../../models/CustomerPref";
import Moment from "../../../models/Moment";
import MomentRun, { MomentRunTrigger } from "../../../models/MomentRun";
import Organizations from "../../../models/Organizations";
import Users from "../../../models/Users";
import { fullenrichService } from "../../http/services/fullenrichService";
import { findActiveMomentUsers } from "./activeUsers";
import { DetectedMove, detectMove } from "./detectMove";
import { draftNewestMoments } from "./draftMessage";
import { getMomentView } from "./view";

export const CREDITS_PER_PERSON = 0.25;
const DEFAULT_MONTHLY_CREDIT_CAP = 25;
const DEFAULT_MAX_PEOPLE = 50;
const MAX_PAGES = 20;
export const STALE_RUN_MS = 60 * 60 * 1000;
const RECENT_RUN_MS = 20 * 60 * 60 * 1000;

export type MomentScanResult = {
  status: "completed" | "skipped" | "failed";
  reason?: "disabled" | "no_profile" | "already_running" | "credit_cap" | "provider_error";
  momentsFound: number;
  peopleChecked: number;
  creditsUsed: number;
};

export type MomentScanOptions = {
  trigger?: MomentRunTrigger;
  startedBy?: string | null;
  /** Called once the scan is recorded, before any search. */
  onStart?: (runId: string) => void;
};

const result = (
  status: MomentScanResult["status"],
  reason?: MomentScanResult["reason"],
  counts: Partial<MomentScanResult> = {}
): MomentScanResult => ({
  status,
  ...(reason ? { reason } : {}),
  momentsFound: 0,
  peopleChecked: 0,
  creditsUsed: 0,
  ...counts,
});

/** Monthly FullEnrich credits per organization. 0 stops every scan. */
export const getMonthlyCreditCap = (): number => {
  const raw = process.env.MOMENTS_MONTHLY_CREDIT_CAP?.trim();
  if (!raw) return DEFAULT_MONTHLY_CREDIT_CAP;
  const cap = Number(raw);
  // A mistyped cap must not lead to spending.
  return Number.isFinite(cap) && cap >= 0 ? cap : 0;
};

export const creditsUsedThisMonth = async (organizationId: string): Promise<number> => {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const total = await MomentRun.sum("credits_used", {
    where: { organization_id: organizationId, started_at: { [Op.gte]: monthStart } },
  });
  return Number(total) || 0;
};

export const startRun = async (
  userId: string,
  organizationId: string,
  source: { trigger: MomentRunTrigger; started_by: string | null }
): Promise<MomentRun | null> => {
  // A crashed scan must not block the organization forever.
  await MomentRun.update(
    { status: "failed", reason: "interrupted", finished_at: new Date() },
    {
      where: {
        organization_id: organizationId,
        status: "running",
        started_at: { [Op.lt]: new Date(Date.now() - STALE_RUN_MS) },
      },
    }
  );
  try {
    return await MomentRun.create({
      user_id: userId,
      organization_id: organizationId,
      status: "running",
      started_at: new Date(),
      ...source,
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) return null;
    throw error;
  }
};

/**
 * Finds recent job moves at watched firms or matching the user's profile.
 * Reads the profile only: it never changes leads, search state or refresh allowances.
 */
export const scanMomentsForUser = async (
  userId: string,
  maxPeople = DEFAULT_MAX_PEOPLE,
  { trigger = "scheduled", startedBy = null, onStart }: MomentScanOptions = {}
): Promise<MomentScanResult> => {
  const user = await Users.findByPk(userId, { attributes: ["id", "organization_id"] });
  const organizationId = user?.organization_id;
  const organization = organizationId ? await Organizations.findByPk(organizationId) : null;
  if (!organizationId || !organization?.momentsModule || !organization.fullenrichModule) {
    return result("skipped", "disabled");
  }

  const source = { trigger, started_by: startedBy };
  // Recorded, so admins can see why an active user gets no moves.
  const skipWithoutProfile = async () => {
    const now = new Date();
    await MomentRun.create({
      user_id: userId, organization_id: organizationId, status: "skipped", reason: "no_profile",
      started_at: now, finished_at: now, ...source,
    });
    return result("skipped", "no_profile");
  };
  const customerPref = await CustomerPref.findOne({ where: { userId } });
  if (!customerPref) return skipWithoutProfile();
  const { watch, hide, window_days } = await getMomentView(userId);
  const domains = (values: string[], exclude: boolean) =>
    values.map((value) => ({ value, exact_match: true, exclude }));
  const searches: Record<string, any>[] = [];
  if (watch.length) {
    // Watched firms may fall outside the ICP, so only the buyer persona applies to them.
    const persona = { ICP: {}, BP: customerPref.BP } as unknown as CustomerPref;
    const { limit: _l, offset: _o, ...filters } = buildFullenrichSearchPayload(persona);
    searches.push({ ...filters, current_company_domains: domains(watch, false) });
  }
  const { limit: _limit, offset: _offset, ...profile } = buildFullenrichSearchPayload(customerPref);
  // Without profile filters this would buy random people.
  if (Object.keys(profile).length) {
    searches.push({ ...profile, ...(hide.length ? { current_company_domains: domains(hide, true) } : {}) });
  }
  if (!searches.length) return skipWithoutProfile();

  const run = await startRun(userId, organizationId, source);
  if (!run) return result("skipped", "already_running");
  onStart?.(run.id);

  let creditsUsed = 0;
  let peopleChecked = 0;
  let pendingCredits = 0;
  try {
    const remaining = getMonthlyCreditCap() - (await creditsUsedThisMonth(organizationId));
    let budget = Math.min(remaining, maxPeople * CREDITS_PER_PERSON);
    if (!(budget >= CREDITS_PER_PERSON)) {
      await run.update({ status: "skipped", reason: "credit_cap", finished_at: new Date() });
      return result("skipped", "credit_cap");
    }

    const moves = new Map<string, DetectedMove>();
    // Watched firms come first, so they get the credits before the cap runs out.
    for (const filters of searches) {
      let searchAfter: string | undefined;
      // People returned before cost nothing, so paging past them does not use the budget.
      for (let page = 0; page < MAX_PAGES && budget >= CREDITS_PER_PERSON; page++) {
        const limit = Math.min(100, Math.floor(budget / CREDITS_PER_PERSON));
        pendingCredits = limit * CREDITS_PER_PERSON;
        // Saved first, so a crash mid-request still counts against the cap.
        await run.update({ credits_used: creditsUsed + pendingCredits });

        const response = await fullenrichService.searchPeople({
          ...filters,
          limit,
          offset: 0,
          current_company_days_since_last_job_change: [
            { min: 0, max: window_days, exclude: false },
          ],
          ...(searchAfter ? { search_after: searchAfter } : {}),
        });
        const people = response.data?.people;
        if (!Array.isArray(people)) throw new Error("FullEnrich returned an invalid people search response");

        const reported = Number(response.data?.metadata?.credits ?? NaN);
        const cost = Number.isFinite(reported) && reported >= 0
          ? reported
          : people.length * CREDITS_PER_PERSON;
        pendingCredits = 0;
        creditsUsed += cost;
        budget -= cost;
        peopleChecked += people.length;

        for (const person of people) {
          const move = detectMove(person, window_days);
          if (!move || (move.company_domain && hide.includes(move.company_domain))) continue;
          moves.set(`${move.person_id}:${move.started_on}`, move);
        }

        const next = response.data?.metadata?.search_after;
        if (!people.length || typeof next !== "string" || !next || next === searchAfter) break;
        searchAfter = next;
      }
    }

    const existing = moves.size
      ? await Moment.findAll({
          where: { user_id: userId, person_id: { [Op.in]: [...moves.values()].map((m) => m.person_id) } },
          attributes: ["person_id", "started_on"],
        })
      : [];
    for (const moment of existing) moves.delete(`${moment.person_id}:${moment.started_on}`);
    if (moves.size) {
      await Moment.bulkCreate(
        [...moves.values()].map((move) => ({ ...move, user_id: userId, organization_id: organizationId })),
        { ignoreDuplicates: true }
      );
    }

    await run.update({
      status: "completed",
      credits_used: creditsUsed,
      people_checked: peopleChecked,
      moments_found: moves.size,
      finished_at: new Date(),
    });
    logger.info({ userId, creditsUsed, peopleChecked, momentsFound: moves.size }, "Moments scan completed");
    return result("completed", undefined, { creditsUsed, peopleChecked, momentsFound: moves.size });
  } catch (error: any) {
    // An HTTP error means nothing was returned. Without a status the request may
    // have been charged, so its credits stay counted.
    if (error?.status) pendingCredits = 0;
    creditsUsed += pendingCredits;
    logger.error({ userId, status: error?.status ?? null, message: error?.message }, "Moments scan failed");
    await run.update({
      status: "failed",
      reason: "provider_error",
      error: String(error?.message ?? error).slice(0, 500),
      credits_used: creditsUsed,
      people_checked: peopleChecked,
      finished_at: new Date(),
    });
    return result("failed", "provider_error", { creditsUsed, peopleChecked });
  }
};

/**
 * Starts a scan without waiting for it to end. Resolves with the run's ID, or
 * with the result if the scan could not start.
 */
export const startScanInBackground = (
  userId: string,
  maxPeople: number,
  adminId: string
): Promise<{ runId: string } | MomentScanResult> =>
  new Promise((resolve, reject) => {
    scanMomentsForUser(userId, maxPeople, {
      trigger: "admin",
      startedBy: adminId,
      onStart: (runId) => resolve({ runId }),
    })
      .then(async (scan) => {
        resolve(scan);
        if (scan.momentsFound) await draftNewestMoments(userId);
      })
      .catch((error) => {
        logger.error({ err: error, userId }, "Moments scan started by an admin failed");
        reject(error);
      });
  });

/** Weekly job: scans active users one at a time, then drafts messages for their newest moves. */
export const runScheduledMomentScans = async (): Promise<void> => {
  for (const user of await findActiveMomentUsers()) {
    try {
      // Stops a second server instance from repeating the same scan.
      const recent = await MomentRun.findOne({
        where: {
          user_id: user.id,
          status: "completed",
          trigger: { [Op.ne]: "news" },
          started_at: { [Op.gte]: new Date(Date.now() - RECENT_RUN_MS) },
        },
      });
      if (recent) continue;
      const scan = await scanMomentsForUser(user.id);
      if (scan.momentsFound) await draftNewestMoments(user.id);
    } catch (error) {
      logger.error({ err: error, userId: user.id }, "Scheduled Moments scan failed");
    }
  }
};
