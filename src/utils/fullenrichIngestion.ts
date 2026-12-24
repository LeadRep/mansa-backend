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

export const isValidFullenrichContact = (value: unknown): value is Record<string, unknown> => {
  const contact = asRecord(value);
  const text = (input: unknown) => typeof input === "string" && input.trim().length > 0;
  return Boolean(contact && (text(contact.linkedin_url) ||
    (text(contact.first_name) && text(contact.last_name) &&
      (text(contact.domain) || text(contact.company_name)))));
};

export const getFullenrichResultRecords = (payload: unknown): unknown[] | undefined => {
  const result = asRecord(payload);
  if (!result) return undefined;
  for (const key of ["data", "datas", "results"]) {
    if (Array.isArray(result[key])) return result[key];
  }
  return undefined;
};

const isFinalStatus = (status: string) =>
  successfulJobStatuses.has(status) || failedJobStatuses.has(status);

const webhookTiming = (job: FullenrichEnrichmentJob) => ({
  first_webhook_at: job.first_webhook_at ?? new Date(),
  last_webhook_at: new Date(),
  webhook_count: (job.webhook_count ?? 0) + 1,
});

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
      // Webhooks can arrive after we fetched the results ourselves. The final one saves
      // its hash, so anything repeated after it does not change the times.
      if (webhookPayloadHash && !job.webhook_payload_hash) {
        await job.update({
          ...webhookTiming(job),
          ...(isFinalStatus(incomingStatus) ? { webhook_payload_hash: webhookPayloadHash } : {}),
        }, { transaction });
      }
      return job.release_request_id
        ? { id: job.release_request_id, userId: job.user_id, organizationId: job.organization_id }
        : null;
    }

    const records = getFullenrichResultRecords(payload);
    const expectedLeadIds = new Set<string>(job.lead_ids || []);
    const processed = new Set<string>(job.processed_lead_ids || []);
    const resultLeadIds = new Set<string>();
    // A notification about single contacts, sent before the whole job ends.
    const partial = !isFinalStatus(incomingStatus);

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

      const requestData = Array.isArray(job.request_payload?.data) ? job.request_payload.data : [];
      const requestedContact = requestData.map(asRecord).find(
        (input: Record<string, unknown> | undefined) => asRecord(input?.custom)?.lead_id === leadId
      );
      const requestedFields = Array.isArray(requestedContact?.enrich_fields)
        ? requestedContact.enrich_fields : null;
      const contactInfo = asRecord(recordData?.contact_info);
      const values = extractFullenrichContactValues(record);
      const email = requestedFields
        ? requestedFields.includes("contact.work_emails") && extractFullenrichContactValues({
            contact_info: {
              most_probable_work_email: contactInfo?.most_probable_work_email,
              work_emails: contactInfo?.work_emails,
            },
          }).email
        : values.email;
      const phone = !requestedFields || requestedFields.includes("contact.phones") ? values.phone : undefined;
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
      // A job that stopped early also lists contacts it never searched.
      if (!failedJobStatuses.has(incomingStatus) || email || phone) processed.add(leadId);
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
      // The final result repeats every contact and has the total cost.
      ...(partial ? {} : {
        cost_credits: typeof payload.cost?.credits === "number" ? payload.cost.credits : job.cost_credits,
        result_payload: payload,
        ...(webhookPayloadHash ? { webhook_payload_hash: webhookPayloadHash } : {}),
      }),
      processed_lead_ids: [...processed],
      // Only webhooks have a hash; results we fetched ourselves are not timed.
      ...(webhookPayloadHash ? webhookTiming(job) : {}),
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

export const failFullenrichJobStart = async (
  jobId: string,
  errorMessage: string,
  status: "FAILED" | "UNKNOWN" = "FAILED"
) => {
  await database.transaction(async (transaction) => {
    const job = await FullenrichEnrichmentJob.findByPk(jobId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!job) throw new Error("Fullenrich enrichment job not found during startup");
    if (job.status === "STARTING" && job.enrichment_id.startsWith("starting-")) {
      await job.update({ status, error_message: errorMessage }, { transaction });
    }
  });
};

export const startPendingFullenrichJob = async (job: FullenrichEnrichmentJob) => {
  const [claimed] = await FullenrichEnrichmentJob.update(
    { status: "STARTING" },
    { where: { id: job.id, status: "PENDING_START", release_request_id: { [Op.ne]: null } } }
  );
  if (!claimed) return false;

  const webhookUrl = process.env.FULLENRICH_WEBHOOK_URL;
  const payload = asRecord(job.request_payload);
  const contacts = Array.isArray(payload?.data) ? payload.data : [];
  if (!webhookUrl || !payload || !contacts.length || contacts.length > 100 ||
      contacts.some((contact) => !isValidFullenrichContact(contact))) {
    await failFullenrichJobStart(job.id, !webhookUrl
      ? "FullEnrich webhook URL is not configured."
      : "This lead does not have enough information for enrichment.");
    return true;
  }

  try {
    const response = await fullenrichService.startBulkEnrichment({
      ...payload,
      webhook_url: webhookUrl,
      // Also notify after each contact, so results appear one by one.
      webhook_events: { contact_finished: webhookUrl },
    }, 0);
    const enrichmentId = response.data?.enrichment_id;
    if (typeof enrichmentId !== "string" || !enrichmentId) {
      throw new Error("FullEnrich did not return an enrichment ID.");
    }
    await confirmFullenrichJobStart(job.id, enrichmentId, "CREATED", null);
  } catch (error: unknown) {
    const providerError = asRecord(error);
    const code = providerError?.status;
    const rejected = typeof code === "number" && code >= 400 && code < 500;
    const message = rejected
      ? "FullEnrich rejected this enrichment request."
      : `FullEnrich may have accepted this request. Check the dashboard for job ${job.id} before retrying.`;
    logger.error({ err: error, jobId: job.id }, "FullEnrich enrichment start failed");
    await failFullenrichJobStart(job.id, message, rejected ? "FAILED" : "UNKNOWN");
  }
  return true;
};

const pollIntervalMs = 5 * 60 * 1000;

export const refreshPendingFullenrichJob = async (job: FullenrichEnrichmentJob) => {
  const status = String(job.status || "").toUpperCase();
  if (status === "PENDING_START" && job.release_request_id) {
    return startPendingFullenrichJob(job);
  }
  if (status === "STARTING" && job.release_request_id && job.updatedAt &&
      new Date(job.updatedAt).getTime() < Date.now() - 2 * 60 * 1000) {
    const [changed] = await FullenrichEnrichmentJob.update({
      status: "UNKNOWN",
      error_message: `FullEnrich may have accepted this request. Check the dashboard for job ${job.id} before retrying.`,
    }, { where: { id: job.id, status: "STARTING", updatedAt: { [Op.lte]: new Date(Date.now() - 2 * 60 * 1000) } } });
    return Boolean(changed);
  }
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
