import { Op, Transaction } from "sequelize";
import FullenrichEnrichmentJob from "../models/FullenrichEnrichmentJob";
import UserLeadReveal from "../models/UserLeadReveal";

const terminalJobStatuses = new Set([
  "FINISHED",
  "COMPLETED",
  "COMPLETE",
  "DONE",
  "SUCCEEDED",
  "CANCELED",
  "CANCELLED",
  "CREDITS_INSUFFICIENT",
  "RATE_LIMIT",
  "FAILED",
  "ERROR",
  "UNKNOWN",
]);

export const completeFullenrichReleaseRequest = async (
  releaseRequestId: string,
  userId: string,
  organizationId: string,
  transaction?: Transaction
) => {
  const jobs = await FullenrichEnrichmentJob.findAll({
    attributes: ["lead_ids", "release_lead_ids", "status"],
    where: {
      release_request_id: releaseRequestId,
      user_id: userId,
      organization_id: organizationId,
    },
    ...(transaction ? { transaction } : {}),
  });

  const leadIds = [
    ...new Set(
      jobs.flatMap((job) =>
        Array.isArray(job.release_lead_ids) ? job.release_lead_ids : []
      )
    ),
  ];
  if (
    jobs.length === 0 ||
    jobs.some(
      (job) => !terminalJobStatuses.has(String(job.status || "").toUpperCase())
    ) ||
    leadIds.length === 0
  ) {
    return { complete: false, leadIds: [] as string[] };
  }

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

  return { complete: true, leadIds };
};

export const getLatestFullenrichJobsForLeads = async (
  userId: string,
  organizationId: string,
  leadIds: string[]
) => {
  if (leadIds.length === 0) return [];

  return FullenrichEnrichmentJob.findAll({
    where: {
      user_id: userId,
      organization_id: organizationId,
      lead_ids: { [Op.overlap]: leadIds },
    },
    order: [["createdAt", "DESC"]],
  });
};
