import { Request, Response } from "express";
import { fn, col, Op } from "sequelize";
import logger from "../../logger";
import FirmNewsRun, { FirmNewsRunStatus } from "../../models/FirmNewsRun";
import MomentFirm from "../../models/MomentFirm";
import Users from "../../models/Users";
import sendResponse from "../../utils/http/sendResponse";
import { startFirmCheck, STALE_CHECK_MS } from "../../utils/services/moments/firmNews";
import { toDomain } from "../../utils/services/moments/firms";

const PAGE_SIZE = 25;
const STATUSES: FirmNewsRunStatus[] = ["running", "ok", "not_found", "blocked", "failed"];

/** Every check of a firm's website, newest first. */
export const listNewsRuns = async (request: Request, response: Response) => {
  try {
    const page = Math.max(1, Math.floor(Number(request.query.page)) || 1);
    const { status, domain } = request.query;
    const where: any = {};
    if (STATUSES.includes(status as FirmNewsRunStatus)) where.status = status;
    if (typeof domain === "string" && domain.trim()) {
      where.domain = { [Op.iLike]: `%${domain.trim().replace(/[\\%_]/g, "\\$&")}%` };
    }
    const { rows, count } = await FirmNewsRun.findAndCountAll({
      where,
      order: [["started_at", "DESC"], ["id", "ASC"]],
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    });
    const [admins, watchers] = await Promise.all([
      Users.findAll({
        where: { id: { [Op.in]: [...new Set(rows.map((run) => run.started_by).filter(Boolean))] as string[] } },
        attributes: ["id", "firstName", "lastName", "email"],
      }),
      MomentFirm.findAll({
        where: { kind: "watch", domain: { [Op.in]: [...new Set(rows.map((run) => run.domain))] } },
        attributes: ["domain", [fn("COUNT", col("id")), "watchers"]],
        group: ["domain"],
        raw: true,
      }) as unknown as Promise<{ domain: string; watchers: string }[]>,
    ]);
    const adminById = new Map(admins.map((user) => [user.id, [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email]));
    const watchersOf = new Map(watchers.map((row) => [row.domain, Number(row.watchers)]));

    sendResponse(response, 200, "News checks retrieved", {
      runs: rows.map((run) => ({
        id: run.id,
        domain: run.domain,
        watchers: watchersOf.get(run.domain) ?? 0,
        // A check cut off by a restart never records its end.
        status: run.status === "running" && Date.now() - run.started_at.getTime() > STALE_CHECK_MS ? "interrupted" : run.status,
        trigger: run.trigger,
        started_by: (run.started_by && adminById.get(run.started_by)) || null,
        news_url: run.news_url,
        page_changed: run.page_changed,
        news_found: run.news_found,
        news_added: run.news_added,
        error: run.error,
        started_at: run.started_at,
        finished_at: run.finished_at,
      })),
      page,
      totalPages: Math.max(1, Math.ceil(count / PAGE_SIZE)),
      total: count,
    });
  } catch (error) {
    logger.error(error, "Admin: listing news checks failed");
    sendResponse(response, 500, "Failed to list news checks");
  }
};

/** Starts a check and answers at once; the list shows its progress. */
export const startNewsRun = async (request: Request, response: Response) => {
  try {
    const domain = typeof request.body?.domain === "string" ? toDomain(request.body.domain) : null;
    if (!domain) {
      sendResponse(response, 400, "Enter a web address such as example.com");
      return;
    }
    // News of a firm nobody watches would be shown to no one.
    if (!(await MomentFirm.findOne({ where: { domain, kind: "watch" } }))) {
      sendResponse(response, 404, "No customer watches this firm");
      return;
    }
    const run = await startFirmCheck(domain, request.user!.id);
    if (!run) {
      sendResponse(response, 409, "This firm was checked in the last 10 minutes");
      return;
    }
    logger.info({ adminId: request.user!.id, domain, runId: run.id }, "Admin started a firm news check");
    sendResponse(response, 202, "Check started", { runId: run.id });
  } catch (error) {
    logger.error(error, "Admin: starting a news check failed");
    sendResponse(response, 500, "Failed to start the check");
  }
};
