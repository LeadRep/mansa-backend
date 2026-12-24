import { Op, UniqueConstraintError } from "sequelize";
import { buildFullenrichSearchPayload } from "../../../controllers/fullenrich/fullenrichLeadGen";
import logger from "../../../logger";
import { CustomerPref } from "../../../models/CustomerPref";
import Moment from "../../../models/Moment";
import MomentRun from "../../../models/MomentRun";
import Organizations from "../../../models/Organizations";
import Users from "../../../models/Users";
import { fullenrichService } from "../../http/services/fullenrichService";
import { DetectedMove, detectMove } from "./detectMove";

export const MOMENTS_WINDOW_DAYS = 90;
const CREDITS_PER_PERSON = 0.25;
const DEFAULT_MONTHLY_CREDIT_CAP = 25;
const DEFAULT_MAX_PEOPLE = 50;
const MAX_PAGES = 20;
const STALE_RUN_MS = 60 * 60 * 1000;
const RECENT_RUN_MS = 20 * 60 * 60 * 1000;
export const ACTIVE_USER_DAYS = 14;

export type MomentScanResult = {
  status: "completed" | "skipped" | "failed";
  reason?: "disabled" | "no_profile" | "already_running" | "credit_cap" | "provider_error";
  momentsFound: number;
  peopleChecked: number;
  creditsUsed: number;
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

const creditsUsedThisMonth = async (organizationId: string): Promise<number> => {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const total = await MomentRun.sum("credits_used", {
    where: { organization_id: organizationId, started_at: { [Op.gte]: monthStart } },
  });
  return Number(total) || 0;
};

const startRun = async (userId: string, organizationId: string): Promise<MomentRun | null> => {
  // A crashed scan must not block the organization forever.
  await MomentRun.update(
    { status: "failed", finished_at: new Date() },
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
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) return null;
    throw error;
  }
};

/**
 * Finds recent job moves that match the user's ICP and buyer persona.
 * Reads the profile only: it never changes leads, search state or refresh allowances.
 */
export const scanMomentsForUser = async (
  userId: string,
  maxPeople = DEFAULT_MAX_PEOPLE
): Promise<MomentScanResult> => {
  const user = await Users.findByPk(userId, { attributes: ["id", "organization_id"] });
  const organizationId = user?.organization_id;
  const organization = organizationId ? await Organizations.findByPk(organizationId) : null;
  if (!organizationId || !organization?.momentsModule || !organization.fullenrichModule) {
    return result("skipped", "disabled");
  }

  const customerPref = await CustomerPref.findOne({ where: { userId } });
  if (!customerPref) return result("skipped", "no_profile");
  const { limit: _limit, offset: _offset, ...filters } = buildFullenrichSearchPayload(customerPref);
  // Without profile filters this would buy random people.
  if (!Object.keys(filters).length) return result("skipped", "no_profile");

  const run = await startRun(userId, organizationId);
  if (!run) return result("skipped", "already_running");

  let creditsUsed = 0;
  let peopleChecked = 0;
  let pendingCredits = 0;
  try {
    const remaining = getMonthlyCreditCap() - (await creditsUsedThisMonth(organizationId));
    let budget = Math.min(remaining, maxPeople * CREDITS_PER_PERSON);
    if (!(budget >= CREDITS_PER_PERSON)) {
      await run.update({ status: "skipped", finished_at: new Date() });
      return result("skipped", "credit_cap");
    }

    const moves = new Map<string, DetectedMove>();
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
          { min: 0, max: MOMENTS_WINDOW_DAYS, exclude: false },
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
        const move = detectMove(person, MOMENTS_WINDOW_DAYS);
        if (move) moves.set(`${move.person_id}:${move.started_on}`, move);
      }

      const next = response.data?.metadata?.search_after;
      if (!people.length || typeof next !== "string" || !next || next === searchAfter) break;
      searchAfter = next;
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
      credits_used: creditsUsed,
      people_checked: peopleChecked,
      finished_at: new Date(),
    });
    return result("failed", "provider_error", { creditsUsed, peopleChecked });
  }
};

/**
 * Weekly job: scans users one at a time in organizations where Moments is on.
 * Only recently active users are scanned, so credits are not spent on people who left.
 */
export const runScheduledMomentScans = async (): Promise<void> => {
  const organizations = await Organizations.findAll({
    where: { momentsModule: true, fullenrichModule: true },
    attributes: ["organization_id"],
  });
  for (const { organization_id } of organizations) {
    const users = await Users.findAll({
      where: {
        organization_id,
        isBlocked: null,
        // Users who were never seen have no date and are left out too.
        lastSeen: { [Op.gte]: new Date(Date.now() - ACTIVE_USER_DAYS * 24 * 60 * 60 * 1000) },
      },
      attributes: ["id"],
      // The shared monthly cap goes to the most recently active users first.
      order: [["lastSeen", "DESC"]],
    });
    for (const user of users) {
      try {
        // Stops a second server instance from repeating the same scan.
        const recent = await MomentRun.findOne({
          where: {
            user_id: user.id,
            status: "completed",
            started_at: { [Op.gte]: new Date(Date.now() - RECENT_RUN_MS) },
          },
        });
        if (!recent) await scanMomentsForUser(user.id);
      } catch (error) {
        logger.error({ err: error, userId: user.id }, "Scheduled Moments scan failed");
      }
    }
  }
};
