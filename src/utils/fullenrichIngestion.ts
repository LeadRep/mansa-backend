import { Op } from "sequelize";
import { database } from "../configs/database/database";
import { Leads } from "../models/Leads";
import FullenrichEnrichmentJob from "../models/FullenrichEnrichmentJob";
import logger from "../logger";
import { extractFullenrichContactValues } from "./fullenrichContactValues";
import {
  completeFullenrichReleaseRequest,
  failedJobStatuses,
  successfulJobStatuses,
} from "./fullenrichRelease";
import { fullenrichService } from "./http/services/fullenrichService";

type ResultPayload = {
  status?: string;
  cost?: { credits?: number };
  data?: unknown[];
  datas?: unknown[];
  results?: unknown[];
  [key: string]: unknown;
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

export const getFullenrichResultRecords = (payload: unknown): unknown[] | undefined => {
  const result = asRecord(payload);
  if (!result) return undefined;
  for (const key of ["data", "datas", "results"]) {
    if (Array.isArray(result[key])) return result[key];
  }
  return undefined;
};

export const ingestFullenrichResult = async (
  jobId: string,
  payload: ResultPayload,
  webhookPayloadHash?: string,
  enrichmentId?: string
) => {
  const release = await database.transaction(async (transaction) => {
    const job = await FullenrichEnrichmentJob.findByPk(jobId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!job) throw new Error("Fullenrich enrichment job not found during result ingestion");

    if (
      enrichmentId &&
      job.enrichment_id !== enrichmentId &&
      !job.enrichment_id.startsWith("starting-")
    ) {
      throw new Error("Fullenrich enrichment ID does not match the job");
    }

    const currentStatus = String(job.status || "").toUpperCase();
    const incomingStatus = typeof payload.status === "string"
      ? payload.status.toUpperCase()
      : currentStatus;
    if (
      job.results_ingested_at ||
      ((successfulJobStatuses.has(currentStatus) || failedJobStatuses.has(currentStatus)) &&
        !successfulJobStatuses.has(incomingStatus) && !failedJobStatuses.has(incomingStatus))
    ) {
      return job.release_request_id
        ? { id: job.release_request_id, userId: job.user_id, organizationId: job.organization_id }
        : null;
    }

    const records = getFullenrichResultRecords(payload);
    const expectedLeadIds = new Set<string>(job.lead_ids || []);
    const processed = new Set<string>(job.processed_lead_ids || []);
    const resultLeadIds = new Set<string>();

    for (const record of records || []) {
      const recordData = asRecord(record);
      const leadId = asRecord(recordData?.custom)?.lead_id;
      if (typeof leadId !== "string" || !expectedLeadIds.has(leadId)) continue;
      resultLeadIds.add(leadId);

      const lead = await Leads.findOne({
        where: { id: leadId, owner_id: job.user_id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!lead) {
        logger.warn({ jobId, leadId }, "Fullenrich result lead no longer exists");
        continue;
      }

      const { email, phone } = extractFullenrichContactValues(record);
      const profile = asRecord(recordData?.profile);
      const employment = asRecord(profile?.employment);
      const current = asRecord(employment?.current);
      await lead.update({
        ...(email ? { email } : {}),
        ...(phone ? { phone } : {}),
        ...(typeof profile?.full_name === "string" && profile.full_name ? { full_name: profile.full_name } : {}),
        ...(typeof profile?.headline === "string" && profile.headline ? { headline: profile.headline } : {}),
        ...(typeof current?.title === "string" && current.title ? { title: current.title } : {}),
      }, { transaction });
      processed.add(leadId);
    }

    const completeResults =
      typeof payload.status === "string" &&
      successfulJobStatuses.has(incomingStatus) &&
      records !== undefined &&
      [...expectedLeadIds].every((leadId) => resultLeadIds.has(leadId));
    if (successfulJobStatuses.has(incomingStatus) && !completeResults) {
      logger.warn({ jobId }, "Fullenrich terminal results are incomplete; release remains pending");
    }

    await job.update({
      ...(enrichmentId ? { enrichment_id: enrichmentId } : {}),
      status: incomingStatus,
      cost_credits: typeof payload.cost?.credits === "number" ? payload.cost.credits : job.cost_credits,
      result_payload: payload,
      ...(webhookPayloadHash ? { webhook_payload_hash: webhookPayloadHash } : {}),
      processed_lead_ids: [...processed],
      ...(completeResults ? { results_ingested_at: new Date() } : {}),
    }, { transaction });

    return job.release_request_id
      ? { id: job.release_request_id, userId: job.user_id, organizationId: job.organization_id }
      : null;
  });

  if (release) {
    await completeFullenrichReleaseRequest(release.id, release.userId, release.organizationId);
  }
};

export const confirmFullenrichJobStart = async (
  jobId: string,
  enrichmentId: string,
  status: string,
  costCredits: number | null
) => {
  await database.transaction(async (transaction) => {
    const job = await FullenrichEnrichmentJob.findByPk(jobId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!job) throw new Error("Fullenrich enrichment job not found during startup");
    if (job.enrichment_id !== enrichmentId && !job.enrichment_id.startsWith("starting-")) {
      throw new Error("Fullenrich enrichment ID does not match the job");
    }
    await job.update({
      enrichment_id: enrichmentId,
      ...(job.status === "STARTING" ? { status, cost_credits: costCredits } : {}),
    }, { transaction });
  });
};

export const failFullenrichJobStart = async (jobId: string, errorMessage: string) => {
  await database.transaction(async (transaction) => {
    const job = await FullenrichEnrichmentJob.findByPk(jobId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!job) throw new Error("Fullenrich enrichment job not found during startup");
    if (job.status === "STARTING" && job.enrichment_id.startsWith("starting-")) {
      await job.update({ status: "FAILED", error_message: errorMessage }, { transaction });
    }
  });
};

const pollIntervalMs = 5 * 60 * 1000;

export const refreshPendingFullenrichJob = async (job: FullenrichEnrichmentJob) => {
  const status = String(job.status || "").toUpperCase();
  if (
    !job.release_request_id ||
    job.results_ingested_at ||
    failedJobStatuses.has(status) ||
    job.enrichment_id.startsWith("starting-") ||
    job.enrichment_id.startsWith("failed-")
  ) return false;

  const cutoff = new Date(Date.now() - pollIntervalMs);
  if (!successfulJobStatuses.has(status) && new Date(job.createdAt) > cutoff) return false;

  const [claimed] = await FullenrichEnrichmentJob.update(
    { last_result_poll_at: new Date() },
    {
      where: {
        id: job.id,
        results_ingested_at: null,
        [Op.or]: [
          { last_result_poll_at: null },
          { last_result_poll_at: { [Op.lte]: cutoff } },
        ],
      },
      silent: true,
    }
  );
  if (!claimed) return false;

  try {
    const result = await fullenrichService.getBulkEnrichment<ResultPayload>(job.enrichment_id);
    await ingestFullenrichResult(job.id, result.data);
    return true;
  } catch (error: unknown) {
    const providerError = error as {
      status?: number;
      originalError?: { response?: { data?: { code?: string } } };
    };
    if (
      providerError.status === 400 &&
      providerError.originalError?.response?.data?.code === "error.enrichment.in_progress"
    ) return true;
    throw error;
  }
};
