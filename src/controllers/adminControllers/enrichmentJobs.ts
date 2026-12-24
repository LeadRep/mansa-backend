import { Request, Response } from "express";
import { Op, QueryTypes, WhereOptions } from "sequelize";
import { database } from "../../configs/database/database";
import logger from "../../logger";
import FullenrichEnrichmentJob from "../../models/FullenrichEnrichmentJob";
import Organizations from "../../models/Organizations";
import Users from "../../models/Users";
import { failedJobStatuses, successfulJobStatuses } from "../../utils/fullenrichRelease";
import sendResponse from "../../utils/http/sendResponse";

const PAGE_SIZE = 25;
const SUMMARY_DAYS = 30;
/** With no notification after this long, the webhook probably does not reach us. */
const LATE_MS = 5 * 60 * 1000;
/** Prepared but never sent to FullEnrich. */
const DRAFTS = ["NOT_STARTED", "SUPERSEDED"];
const SUCCESSFUL = [...successfulJobStatuses];
const FAILED = [...failedJobStatuses];

const FILTERS: Record<string, WhereOptions> = {
  running: { status: { [Op.notIn]: [...DRAFTS, ...SUCCESSFUL, ...FAILED] } },
  completed: { status: { [Op.in]: SUCCESSFUL } },
  failed: { status: { [Op.in]: FAILED } },
};

const secondsSince = (start: Date, end: Date | null) =>
  end ? Math.max(0, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 100) / 10) : null;

/** Seconds until our own check got the results, when the final webhook had not arrived by then. */
const getBackupSeconds = (job: FullenrichEnrichmentJob) => {
  if (!job.last_result_poll_at || !job.results_ingested_at) return null;
  const finalWebhookInTime = job.webhook_payload_hash &&
    !(job.last_webhook_at && new Date(job.last_webhook_at).getTime() > new Date(job.results_ingested_at).getTime() + 1000);
  return finalWebhookInTime ? null : secondsSince(job.createdAt, job.results_ingested_at);
};

const getRequestedFields = (job: FullenrichEnrichmentJob) => {
  const data = job.request_payload?.data;
  const requested = new Set(Array.isArray(data) ? data.flatMap((contact: any) => contact?.enrich_fields ?? []) : []);
  return [
    ...(requested.has("contact.work_emails") ? ["email"] : []),
    ...(requested.has("contact.phones") ? ["phone"] : []),
  ];
};

/** Lead enrichment jobs with the time FullEnrich took to notify us, newest first. */
export const listEnrichmentJobs = async (request: Request, response: Response) => {
  try {
    const page = Math.max(1, Math.floor(Number(request.query.page)) || 1);
    const filter = String(request.query.status ?? "");
    const [{ rows, count }, [summary]] = await Promise.all([
      FullenrichEnrichmentJob.findAndCountAll({
        attributes: { exclude: ["result_payload"] },
        where: Object.keys(FILTERS).includes(filter) ? FILTERS[filter] : { status: { [Op.notIn]: DRAFTS } },
        order: [["createdAt", "DESC"], ["id", "ASC"]],
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      }),
      // Only finished jobs count, because the last notification of the others is still to come.
      database.query(
        `SELECT count(*)::int AS jobs,
                count(*) FILTER (WHERE status IN (:failed))::int AS failed,
                coalesce(sum(cost_credits), 0)::int AS credits,
                count(first_webhook_at) FILTER (WHERE status IN (:successful))::int AS measured,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_webhook_at - "createdAt"))
                  FILTER (WHERE status IN (:successful)) AS first_median,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM last_webhook_at - "createdAt"))
                  FILTER (WHERE status IN (:successful)) AS last_median,
                max(extract(epoch FROM last_webhook_at - "createdAt"))
                  FILTER (WHERE status IN (:successful)) AS last_max
         FROM "FullenrichEnrichmentJobs"
         WHERE status NOT IN (:drafts) AND "createdAt" >= now() - make_interval(days => :days)`,
        {
          type: QueryTypes.SELECT,
          replacements: { successful: SUCCESSFUL, failed: FAILED, drafts: DRAFTS, days: SUMMARY_DAYS },
        }
      ) as Promise<Array<Record<string, any>>>,
    ]);

    const [users, organizations] = await Promise.all([
      Users.findAll({
        where: { id: { [Op.in]: [...new Set(rows.map((job) => job.user_id))] } },
        attributes: ["id", "firstName", "lastName", "email"],
      }),
      Organizations.findAll({
        where: { organization_id: { [Op.in]: [...new Set(rows.map((job) => job.organization_id))] } },
        attributes: ["organization_id", "name"],
      }),
    ]);
    const userById = new Map(users.map((user) => [user.id, user]));
    const orgById = new Map(organizations.map((org) => [org.organization_id, org.name]));
    const round = (value: unknown) => (value === null || value === undefined ? null : Math.round(Number(value)));

    sendResponse(response, 200, "Enrichment jobs retrieved", {
      summary: {
        days: SUMMARY_DAYS,
        jobs: summary.jobs,
        failed: summary.failed,
        credits: summary.credits,
        measured: summary.measured,
        first_median_seconds: round(summary.first_median),
        last_median_seconds: round(summary.last_median),
        last_max_seconds: round(summary.last_max),
      },
      jobs: rows.map((job) => {
        const user = userById.get(job.user_id);
        const status = String(job.status || "").toUpperCase();
        const state = failedJobStatuses.has(status) ? "failed" : successfulJobStatuses.has(status) ? "completed" : "running";
        return {
          id: job.id,
          enrichment_id: String(job.enrichment_id).startsWith("starting-") ? null : job.enrichment_id,
          user_id: job.user_id,
          user_name: user ? [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email : null,
          organization_name: orgById.get(job.organization_id) ?? null,
          state,
          provider_status: status,
          error: job.error_message,
          fields: getRequestedFields(job),
          leads: (job.lead_ids || []).length,
          leads_done: (job.processed_lead_ids || []).length,
          credits: job.cost_credits,
          started_at: job.createdAt,
          first_webhook_seconds: secondsSince(job.createdAt, job.first_webhook_at),
          last_webhook_seconds: secondsSince(job.createdAt, job.last_webhook_at),
          webhook_count: job.webhook_count,
          backup_seconds: getBackupSeconds(job),
          webhook_late: state === "running" && !job.first_webhook_at &&
            Date.now() - new Date(job.createdAt).getTime() > LATE_MS,
        };
      }),
      page,
      totalPages: Math.max(1, Math.ceil(count / PAGE_SIZE)),
      total: count,
    });
  } catch (error) {
    logger.error(error, "Admin: listing enrichment jobs failed");
    sendResponse(response, 500, "Failed to list enrichment jobs");
  }
};
