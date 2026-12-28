import { Request, Response } from "express";
import { Op } from "sequelize";
import { validate as isUuid } from "uuid";
import logger from "../../logger";
import MomentRun, { MomentRunStatus } from "../../models/MomentRun";
import MomentSetting from "../../models/MomentSetting";
import Organizations from "../../models/Organizations";
import Users from "../../models/Users";
import sendResponse from "../../utils/http/sendResponse";
import {
  CREDITS_PER_PERSON,
  creditsUsedThisMonth,
  getMonthlyCreditCap,
  startScanInBackground,
  STALE_RUN_MS,
} from "../../utils/services/moments/scanMoments";
import { loadOrganizationContext } from "../../utils/organizationContext";

const PAGE_SIZE = 25;
const STATUSES: MomentRunStatus[] = ["running", "completed", "skipped", "failed"];
const MESSAGES: Record<string, string> = {
  disabled: "Moments or FullEnrich is off for this organization",
  no_profile: "This user has no target profile to search with",
  already_running: "A scan is already running for this organization",
};

const nameOf = (user?: Users | null) =>
  user ? [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email : null;

/** Every scan, newest first. */
export const listMomentRuns = async (request: Request, response: Response) => {
  try {
    const page = Math.max(1, Math.floor(Number(request.query.page)) || 1);
    const { status, userId } = request.query;
    const where: any = {};
    if (STATUSES.includes(status as MomentRunStatus)) where.status = status;
    if (typeof userId === "string" && isUuid(userId)) where.user_id = userId;

    const { rows, count } = await MomentRun.findAndCountAll({
      where,
      order: [["started_at", "DESC"]],
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    });
    const [users, organizations] = await Promise.all([
      Users.findAll({
        where: { id: { [Op.in]: [...new Set(rows.flatMap((r) => [r.user_id, r.started_by]).filter(Boolean))] } },
        attributes: ["id", "firstName", "lastName", "email"],
      }),
      Organizations.findAll({
        where: { organization_id: { [Op.in]: [...new Set(rows.map((r) => r.organization_id))] } },
        attributes: ["organization_id", "name"],
      }),
    ]);
    const userById = new Map(users.map((user) => [user.id, user]));
    const orgById = new Map(organizations.map((org) => [org.organization_id, org.name]));

    sendResponse(response, 200, "Scans retrieved", {
      runs: rows.map((run) => ({
        id: run.id,
        user_id: run.user_id,
        user_name: nameOf(userById.get(run.user_id)),
        user_email: userById.get(run.user_id)?.email ?? null,
        organization_name: orgById.get(run.organization_id) ?? null,
        // A scan cut off by a restart never records its end.
        status: run.status === "running" && Date.now() - run.started_at.getTime() > STALE_RUN_MS ? "interrupted" : run.status,
        trigger: run.trigger,
        started_by: nameOf(userById.get(run.started_by)),
        reason: run.reason,
        error: run.error,
        credits_used: Number(run.credits_used),
        people_checked: run.people_checked,
        moments_found: run.moments_found,
        started_at: run.started_at,
        finished_at: run.finished_at,
      })),
      page,
      totalPages: Math.max(1, Math.ceil(count / PAGE_SIZE)),
      total: count,
    });
  } catch (error) {
    logger.error(error, "Admin: listing Moments scans failed");
    sendResponse(response, 500, "Failed to list scans");
  }
};

/** What an admin should know before starting a scan for this user. */
export const getMomentScanInfo = async (request: Request, response: Response) => {
  try {
    const { userId } = request.params;
    const user = isUuid(userId)
      ? await Users.findByPk(userId, {
          attributes: ["id", "firstName", "lastName", "email", "organization_id", "lastSeen"],
        })
      : null;
    if (!user) {
      sendResponse(response, 404, "User not found");
      return;
    }
    const [organization, used, setting] = await Promise.all([
      loadOrganizationContext(user.id),
      creditsUsedThisMonth(user.organization_id),
      MomentSetting.findByPk(user.id, { attributes: ["last_brief_at"] }),
    ]);
    sendResponse(response, 200, "Scan information retrieved", {
      user: { id: user.id, name: nameOf(user), email: user.email, last_seen: user.lastSeen },
      organization_name: organization?.name ?? null,
      enabled: Boolean(organization?.features.has("moments") && organization.features.has("fullenrich")),
      credits_used: used,
      credit_cap: getMonthlyCreditCap(),
      credits_per_person: CREDITS_PER_PERSON,
      last_email_at: setting?.last_brief_at ?? null,
    });
  } catch (error) {
    logger.error(error, "Admin: reading Moments scan information failed");
    sendResponse(response, 500, "Failed to read scan information");
  }
};

/** Starts a scan and answers at once; the list shows its progress. */
export const startMomentRun = async (request: Request, response: Response) => {
  try {
    const { userId, maxPeople } = request.body ?? {};
    if (!isUuid(userId) || !Number.isInteger(maxPeople) || maxPeople < 1 || maxPeople > 100) {
      sendResponse(response, 400, "userId and maxPeople (1 to 100) are required");
      return;
    }
    const outcome = await startScanInBackground(userId, maxPeople, request.user!.id);
    if ("runId" in outcome) {
      logger.info({ adminId: request.user!.id, userId, maxPeople, runId: outcome.runId }, "Admin started a Moments scan");
      sendResponse(response, 202, "Scan started", { runId: outcome.runId });
      return;
    }
    sendResponse(response, 409, MESSAGES[outcome.reason ?? ""] ?? "The scan could not start", { reason: outcome.reason });
  } catch (error) {
    logger.error(error, "Admin: starting a Moments scan failed");
    sendResponse(response, 500, "Failed to start the scan");
  }
};
