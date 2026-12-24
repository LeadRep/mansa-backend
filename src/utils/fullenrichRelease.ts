import { Op, Transaction } from "sequelize";
import FullenrichEnrichmentJob from "../models/FullenrichEnrichmentJob";
import UserLeadReveal from "../models/UserLeadReveal";

export const successfulJobStatuses = new Set([
  "FINISHED",
  "COMPLETED",
  "COMPLETE",
  "DONE",
  "SUCCEEDED",
]);
export const failedJobStatuses = new Set([
  "CANCELED",
  "CANCELLED",
  "CREDITS_INSUFFICIENT",
  "RATE_LIMIT",
  "FAILED",
  "ERROR",
  "UNKNOWN",
]);

/**
 * Shows the requested leads whose results are known, even while others are
 * still being searched. `complete` tells whether all of them are.
 */
export const completeFullenrichReleaseRequest = async (
  releaseRequestId: string,
  userId: string,
  organizationId: string,
  transaction?: Transaction
) => {
  const jobs = await FullenrichEnrichmentJob.findAll({
    attributes: ["lead_ids", "release_lead_ids", "status", "results_ingested_at", "processed_lead_ids"],
    where: {
      release_request_id: releaseRequestId,
      user_id: userId,
      organization_id: organizationId,
    },
    ...(transaction ? { transaction } : {}),
  });

  const isFinished = (job: FullenrichEnrichmentJob) => {
    const status = String(job.status || "").toUpperCase();
    return failedJobStatuses.has(status) ||
      (successfulJobStatuses.has(status) && Boolean(job.results_ingested_at));
  };
  const leadIds = [
    ...new Set(
      jobs.flatMap((job): string[] => {
        const requested: string[] = job.release_lead_ids || [];
        return isFinished(job)
          ? requested
          : requested.filter((leadId) => (job.processed_lead_ids || []).includes(leadId));
      })
    ),
  ];
  if (leadIds.length === 0) return { complete: false, leadIds };

  await UserLeadReveal.bulkCreate(
    leadIds.map((leadId) => ({
      user_id: userId,
      lead_id: leadId,
      revealed_at: new Date(),
    })),
    {
      ignoreDuplicates: true,
      ...(transaction ? { transaction } : {}),
    }
  );

  return { complete: jobs.every(isFinished), leadIds };
};

export const getLatestFullenrichJobsForLeads = async (
  userId: string,
  organizationId: string,
  leadIds: string[],
  transaction?: Transaction
) => {
  if (leadIds.length === 0) return [];

  return FullenrichEnrichmentJob.findAll({
    where: {
      user_id: userId,
      organization_id: organizationId,
      lead_ids: { [Op.overlap]: leadIds },
    },
    order: [["createdAt", "DESC"]],
    ...(transaction ? { transaction } : {}),
  });
};
