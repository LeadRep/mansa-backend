import { hideProviderName } from "../../utils/hideProviderName";
import { randomUUID } from "crypto";
import { Request, Response } from "express";
import { Op } from "sequelize";
import { validate as isUuid } from "uuid";
import ContactSearchEnrichmentJob, {
  SearchContactInput,
  SearchContactResult,
} from "../../models/ContactSearchEnrichmentJob";
import logger from "../../logger";
import sendResponse from "../../utils/http/sendResponse";
import { isFullenrichEnabledForUser } from "../../utils/fullenrichModule";
import { fullenrichService } from "../../utils/http/services/fullenrichService";
import { extractFullenrichContactValues } from "../../utils/fullenrichContactValues";
import { failedJobStatuses, successfulJobStatuses } from "../../utils/fullenrichRelease";

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

const parseInputs = (value: unknown): SearchContactInput[] | null => {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) return null;
  const inputs: SearchContactInput[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    const record = asRecord(item);
    if (!record || typeof record.id !== "string" || !record.id.trim() ||
        record.id.length > 100 || ids.has(record.id)) return null;
    const input: SearchContactInput = { id: record.id };
    for (const key of ["first_name", "last_name", "company_name", "domain", "linkedin_url"] as const) {
      if (record[key] !== undefined && record[key] !== null) {
        if (typeof record[key] !== "string" || record[key].length > 500) return null;
        const text = record[key].trim();
        if (text) input[key] = text;
      }
    }
    if (!input.linkedin_url &&
        !(input.first_name && input.last_name && (input.domain || input.company_name))) return null;
    ids.add(input.id);
    inputs.push(input);
  }
  return inputs;
};

const publicJob = (job: ContactSearchEnrichmentJob) => ({
  id: job.id,
  request_id: job.request_id,
  status: job.status,
  results: job.results,
  error: job.scope === "admin" ? job.error_message : hideProviderName(job.error_message),
});

const start = (requireModule: boolean) => async (request: Request, response: Response) => {
  const userId = request.user?.id;
  const scope = requireModule ? "user" : "admin";
  try {
    if (!userId) return sendResponse(response, 401, "Authentication required");
    if (requireModule && !(await isFullenrichEnabledForUser(userId))) {
      return sendResponse(response, 403, "FullEnrich is not enabled for this organization");
    }
    const requestId = request.body?.requestId;
    const inputs = parseInputs(request.body?.contacts);
    if (typeof requestId !== "string" || !isUuid(requestId) || !inputs) {
      return sendResponse(response, 400, "Provide a request ID and 1–100 valid, uniquely identified contacts.");
    }
    const [job, created] = await ContactSearchEnrichmentJob.findOrCreate({
      where: { user_id: userId, request_id: requestId },
      defaults: { id: randomUUID(), user_id: userId, request_id: requestId, scope, status: "STARTING", inputs },
    });
    if (!created) {
      if (job.scope !== scope || JSON.stringify(job.inputs) !== JSON.stringify(inputs)) {
        return sendResponse(response, 409, "This request ID was already used for different contacts.");
      }
      return sendResponse(response, 200, "Enrichment request found", publicJob(job));
    }

    try {
      const result = await fullenrichService.startBulkEnrichment<{ enrichment_id?: string }>({
        name: `Contact search ${requestId}`,
        data: inputs.map(({ id, ...input }) => ({
          ...input,
          enrich_fields: ["contact.work_emails", ...(!requireModule ? ["contact.phones"] : [])],
          custom: { contact_id: id },
        })),
      }, 0);
      if (typeof result.data?.enrichment_id !== "string" || !result.data.enrichment_id) {
        throw new Error("FullEnrich did not return an enrichment ID.");
      }
      await job.update({ provider_id: result.data.enrichment_id, status: "CREATED" });
    } catch (error: unknown) {
      const status = asRecord(error)?.status;
      const rejected = typeof status === "number" && status >= 400 && status < 500;
      await job.update({
        status: rejected ? "FAILED" : "UNKNOWN",
        error_message: rejected
          ? "FullEnrich rejected the request. Check the input and try again."
          : `The provider may have accepted this request. Check FullEnrich for Contact search ${requestId} before retrying.`,
      });
      logger.error({ err: error, jobId: job.id }, "Search contact enrichment start failed");
    }
    return sendResponse(response, 200, "Enrichment request recorded", publicJob(job));
  } catch (error: unknown) {
    logger.error({ err: error, userId }, "Could not start search contact enrichment");
    return sendResponse(response, 500, "Could not start contact enrichment");
  }
};

const getJob = (requireModule: boolean) => async (request: Request, response: Response) => {
  const userId = request.user?.id;
  const scope = requireModule ? "user" : "admin";
  try {
    if (!userId) return sendResponse(response, 401, "Authentication required");
    if (requireModule && !(await isFullenrichEnabledForUser(userId))) {
      return sendResponse(response, 403, "FullEnrich is not enabled for this organization");
    }
    const job = await ContactSearchEnrichmentJob.findOne({ where: { id: request.params.jobId, user_id: userId, scope } });
    if (!job) return sendResponse(response, 404, "Enrichment request not found");
    if (!job.provider_id || successfulJobStatuses.has(job.status) || failedJobStatuses.has(job.status)) {
      return sendResponse(response, 200, "Enrichment request found", publicJob(job));
    }
    const cutoff = new Date(Date.now() - 5 * 60 * 1000);
    const [claimed] = await ContactSearchEnrichmentJob.update(
      { last_result_poll_at: new Date() },
      {
        where: {
          id: job.id,
          user_id: userId,
          [Op.or]: [
            { last_result_poll_at: null },
            { last_result_poll_at: { [Op.lte]: cutoff } },
          ],
        },
        silent: true,
      }
    );
    if (!claimed) return sendResponse(response, 200, "Enrichment is still processing", publicJob(job));
    let provider;
    try {
      provider = await fullenrichService.getBulkEnrichment<{
        status?: string;
        data?: unknown[];
      }>(job.provider_id);
    } catch (error: unknown) {
      const originalError = asRecord(asRecord(error)?.originalError);
      const providerError = asRecord(asRecord(originalError?.response)?.data);
      if (asRecord(error)?.status === 400 && providerError?.code === "error.enrichment.in_progress") {
        return sendResponse(response, 200, "Enrichment is still processing", publicJob(job));
      }
      if (asRecord(error)?.status === 402 && typeof providerError?.status === "string" &&
          failedJobStatuses.has(providerError.status.toUpperCase())) {
        const status = providerError.status.toUpperCase();
        await job.update({ status, error_message: `FullEnrich enrichment ended with status ${status}.` });
        return sendResponse(response, 200, "Enrichment request found", publicJob(job));
      }
      throw error;
    }
    if (typeof provider.data?.status !== "string") {
      throw new Error("FullEnrich returned an invalid enrichment status.");
    }
    const status = provider.data.status.toUpperCase();
    if (successfulJobStatuses.has(status)) {
      if (!Array.isArray(provider.data.data)) {
        return sendResponse(response, 200, "Enrichment is still processing", publicJob(job));
      }
      const expected = new Set(job.inputs.map((input) => input.id));
      const results = new Map<string, SearchContactResult>();
      for (const value of provider.data.data) {
        const record = asRecord(value);
        const id = asRecord(record?.custom)?.contact_id;
        if (typeof id !== "string" || !expected.has(id)) continue;
        const contactInfo = asRecord(record?.contact_info);
        const email = extractFullenrichContactValues({ contact_info: {
          most_probable_work_email: contactInfo?.most_probable_work_email,
          work_emails: contactInfo?.work_emails,
        } }).email || null;
        const phones = [contactInfo?.most_probable_phone,
          ...(Array.isArray(contactInfo?.phones) ? contactInfo.phones : [])];
        const mobile = phones.map(asRecord).find((phone) =>
          phone?.line_type === "MOBILE" && typeof phone.number === "string" && /\d/.test(phone.number));
        const phone = !requireModule && typeof mobile?.number === "string" ? mobile.number.trim() : null;
        results.set(id, { id, email, phone });
      }
      if (results.size !== expected.size) {
        return sendResponse(response, 200, "Enrichment is still processing", publicJob(job));
      }
      await job.update({ status, results: [...results.values()] });
    } else if (failedJobStatuses.has(status)) {
      await job.update({ status, error_message: `FullEnrich enrichment ended with status ${status}.` });
    } else {
      await job.update({ status });
    }
    return sendResponse(response, 200, "Enrichment request found", publicJob(job));
  } catch (error: unknown) {
    logger.error({ err: error, userId }, "Could not retrieve search contact enrichment");
    return sendResponse(response, 500, "Could not retrieve contact enrichment status");
  }
};

export const startUserSearchContactEnrichment = start(true);
export const getUserSearchContactEnrichment = getJob(true);
export const startAdminSearchContactEnrichment = start(false);
export const getAdminSearchContactEnrichment = getJob(false);
