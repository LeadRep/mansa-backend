import { Request, Response } from "express";
import crypto from "crypto";
import { Op } from "sequelize";
import sendResponse from "../../utils/http/sendResponse";
import logger from "../../logger";
import { isFullenrichEnabledForUser, getUserFullenrichOrganization } from "../../utils/fullenrichModule";
import { fullenrichService } from "../../utils/http/services/fullenrichService";
import FullenrichEnrichmentJob from "../../models/FullenrichEnrichmentJob";
import Users from "../../models/Users";
import { CustomerPref } from "../../models/CustomerPref";
import FullenrichApiTrace from "../../models/FullenrichApiTrace";
import { traceFullenrichCall } from "../../utils/fullEnrichTrace";
import { database } from "../../configs/database/database";
import { LeadStatus, Leads } from "../../models/Leads";
import { CANONICAL_INDUSTRIES } from "../../utils/fullenrichEnums";
import { getRevealedLeadIdSet } from "../../utils/revealedLeadContacts";
import { extractFullenrichContactValues } from "../../utils/fullenrichContactValues";
import {
  completeFullenrichReleaseRequest,
  getLatestFullenrichJobsForLeads,
} from "../../utils/fullenrichRelease";
import { isFullenrichPhoneEnrichmentDisabled } from "../../utils/fullenrichConfig";

const successfulJobStatuses = new Set([
  "FINISHED",
  "COMPLETED",
  "COMPLETE",
  "DONE",
  "SUCCEEDED",
]);
const failedJobStatuses = new Set([
  "CANCELED",
  "CANCELLED",
  "CREDITS_INSUFFICIENT",
  "RATE_LIMIT",
  "FAILED",
  "ERROR",
  "UNKNOWN",
]);

type FullenrichContactField = "email" | "phone";
type RequestedLeadFields = {
  lead_id: string;
  fields: Partial<Record<FullenrichContactField, string>>;
};
type RequestedLeadFieldSet = {
  lead_id: string;
  fields: FullenrichContactField[];
  notRequestedFields: FullenrichContactField[];
};

const isMissingContactValue = (value: string | null | undefined) => {
  const normalized = value?.trim().toLowerCase();
  return (
    !normalized ||
    normalized === "na" ||
    normalized === "n/a" ||
    normalized === "email_not_unlocked@domain.com" ||
    normalized.includes("@domain.com")
  );
};

const getRequestedLeadFields = (
  job: FullenrichEnrichmentJob,
  allowedLeadIds: Set<string>
): RequestedLeadFieldSet[] => {
  const requestPayload = job.request_payload as { data?: unknown[] } | null;
  const requestData = Array.isArray(requestPayload?.data) ? requestPayload.data : [];
  if (requestData.length === 0) {
    const jobLeadIds: string[] = Array.isArray(job.lead_ids)
      ? job.lead_ids.filter(
          (leadId: unknown): leadId is string => typeof leadId === "string"
        )
      : [];
    return jobLeadIds
      .filter((leadId) => allowedLeadIds.has(leadId))
      .map((lead_id) => ({
        lead_id,
        fields: ["email", "phone"],
        notRequestedFields: [],
      }));
  }

  return requestData.flatMap((contact) => {
    if (typeof contact !== "object" || contact === null || Array.isArray(contact)) {
      return [];
    }

    const contactData = contact as Record<string, unknown>;
    const custom = contactData.custom;
    const leadId =
      typeof custom === "object" && custom !== null && !Array.isArray(custom)
        ? (custom as Record<string, unknown>).lead_id
        : undefined;
    if (typeof leadId !== "string" || !allowedLeadIds.has(leadId)) return [];

    const requested = Array.isArray(contactData.enrich_fields)
      ? contactData.enrich_fields.filter(
          (field): field is string => typeof field === "string"
        )
      : [];
    const fields: FullenrichContactField[] = [
      ...(requested.includes("contact.work_emails") ? ["email" as const] : []),
      ...(requested.includes("contact.phones") ? ["phone" as const] : []),
    ];
    return [{
      lead_id: leadId,
      fields,
      notRequestedFields: (["email", "phone"] as const).filter(
        (field) => !fields.includes(field)
      ),
    }];
  });
};

const getFieldState = (
  status: string,
  value: string | null | undefined
): string => {
  if (!isMissingContactValue(value)) return "Found";
  if (failedJobStatuses.has(status)) return "Failed";
  if (successfulJobStatuses.has(status)) return "Not found";
  return "Searching";
};

const getFullenrichResultRecords = (payload: unknown): unknown[] => {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return [];
  }
  const result = payload as Record<string, unknown>;
  for (const key of ["data", "datas", "results"]) {
    if (Array.isArray(result[key])) return result[key];
  }
  return [];
};

const redactFullenrichResultPayload = (
  payload: unknown,
  revealedLeadIds: Set<string>
) => {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }
  const result = payload as Record<string, unknown>;
  const data = getFullenrichResultRecords(payload).filter((record) => {
    if (typeof record !== "object" || record === null || Array.isArray(record)) {
      return false;
    }
    const custom = (record as Record<string, unknown>).custom;
    const leadId =
      typeof custom === "object" && custom !== null && !Array.isArray(custom)
        ? (custom as Record<string, unknown>).lead_id
        : undefined;
    return typeof leadId === "string" && revealedLeadIds.has(leadId);
  });

  return {
    ...(typeof result.enrichment_id === "string"
      ? { enrichment_id: result.enrichment_id }
      : {}),
    ...(typeof result.status === "string" ? { status: result.status } : {}),
    ...(result.cost !== undefined ? { cost: result.cost } : {}),
    data,
  };
};

export const getFullenrichIndustries = async (_request: Request, response: Response) =>
  sendResponse(response, 200, "Fullenrich industries fetched", CANONICAL_INDUSTRIES);

const requireFullenrich = async (request: Request, response: Response) => {
  const userId = request.user?.id;
  if (!userId) return { ok: false as const, status: 401, message: "Unauthorized" };

  const enabled = await isFullenrichEnabledForUser(userId);
  if (!enabled) {
    return { ok: false as const, status: 403, message: "Fullenrich is not enabled for this organization" };
  }

  const organization = await getUserFullenrichOrganization(userId);
  if (!organization?.organization_id) {
    return { ok: false as const, status: 404, message: "Organization not found" };
  }
  return { ok: true as const, userId, organization };
};

export const getFullenrichCredits = async (request: Request, response: Response) => {
  const gate = await requireFullenrich(request, response);
  if (!gate.ok) return sendResponse(response, gate.status, gate.message);

  try {
    const result = await fullenrichService.getCredits();
    return sendResponse(response, 200, "Fullenrich credits fetched", result.data);
  } catch (error: any) {
    logger.error(error, "Fullenrich credits request failed:");
    return sendResponse(response, error.status || 502, "Fullenrich request failed", null, error.message);
  }
};

export const searchFullenrichPeople = async (request: Request, response: Response) => {
  const gate = await requireFullenrich(request, response);
  if (!gate.ok) return sendResponse(response, gate.status, gate.message);

  try {
    const requestedLimit = Number(request.body?.limit);
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(100, Math.max(1, Math.floor(requestedLimit)))
      : 100;
    const payload = {
      ...request.body,
      limit,
    };
    const result = await fullenrichService.searchPeople(payload);
    return sendResponse(response, 200, "Fullenrich people search completed", result.data);
  } catch (error: any) {
    logger.error(error, "Fullenrich people search failed:");
    return sendResponse(response, error.status || 502, "Fullenrich people search failed", null, error.message);
  }
};

export const startFullenrichBulkEnrichment = async (request: Request, response: Response) => {
  const gate = await requireFullenrich(request, response);
  if (!gate.ok) return sendResponse(response, gate.status, gate.message);

  try {
    const data = Array.isArray(request.body?.data) ? request.body.data : [];
    if (!data.length) return sendResponse(response, 400, "data must contain at least one contact");
    if (data.length > 100) return sendResponse(response, 400, "Fullenrich accepts up to 100 contacts per batch");

    const enrichmentData = isFullenrichPhoneEnrichmentDisabled()
      ? request.body.data.map((contact: Record<string, unknown>) => {
          const enrichFields = contact?.enrich_fields;
          return Array.isArray(enrichFields)
            ? {
                ...contact,
                enrich_fields: enrichFields.filter((field) => field !== "contact.phones"),
              }
            : contact;
        })
      : request.body.data;
    const payload = {
      name: request.body?.name || `Fullenrich enrichment ${new Date().toISOString()}`,
      webhook_url: process.env.FULLENRICH_WEBHOOK_URL,
      webhook_events: request.body?.webhook_events,
      data: enrichmentData,
    };

    if (!payload.webhook_url) {
      return sendResponse(response, 500, "FULLENRICH_WEBHOOK_URL is not configured");
    }

    const result = await fullenrichService.startBulkEnrichment(payload);
    const enrichmentId = result.data?.enrichment_id;
    if (!enrichmentId) {
      throw new Error("Fullenrich did not return an enrichment_id");
    }

    const leadIds = data
      .map((contact: any) => contact?.custom?.lead_id)
      .filter((leadId: unknown): leadId is string => typeof leadId === "string" && leadId.length > 0);

    const job = await FullenrichEnrichmentJob.create({
      user_id: gate.userId,
      organization_id: gate.organization.organization_id,
      lead_ids: leadIds,
      enrichment_id: enrichmentId,
      name: payload.name,
      status: "CREATED",
      request_payload: payload,
    });

    return sendResponse(response, 200, "Fullenrich bulk enrichment started", {
      jobId: job.id,
      enrichmentId,
      status: job.status,
    });
  } catch (error: any) {
    logger.error(error, "Fullenrich bulk enrichment failed:");
    return sendResponse(response, error.status || 502, "Fullenrich bulk enrichment failed", null, error.message);
  }
};

export const releaseFullenrichResults = async (request: Request, response: Response) => {
  const gate = await requireFullenrich(request, response);
  if (!gate.ok) return sendResponse(response, gate.status, gate.message);

  const rawLeadIds: unknown = request.body?.leadIds;
  if (
    !Array.isArray(rawLeadIds) ||
    rawLeadIds.length === 0 ||
    rawLeadIds.length > 100 ||
    rawLeadIds.some((leadId) => typeof leadId !== "string")
  ) {
    return sendResponse(response, 400, "leadIds must contain between 1 and 100 lead IDs");
  }

  const leadIds = [...new Set(rawLeadIds as string[])];

  try {
    const [user, customerPref] = await Promise.all([
      Users.findByPk(gate.userId, { attributes: ["subscriptionName"] }),
      CustomerPref.findOne({ where: { userId: gate.userId } }),
    ]);
    const maxLeads =
      user?.subscriptionName || customerPref?.subscriptionName ? 20 : 10;
    const currentLeads = await Leads.findAll({
      attributes: ["id"],
      where: { owner_id: gate.userId, status: LeadStatus.NEW },
      order: [["createdAt", "DESC"]],
      limit: maxLeads,
    });
    const currentLeadIds = currentLeads.map((lead) => lead.id);
    if (
      leadIds.length !== currentLeadIds.length ||
      currentLeadIds.some((leadId) => !leadIds.includes(leadId))
    ) {
      return sendResponse(response, 400, "Enrichment can only be requested for all current leads");
    }

    const jobs = await getLatestFullenrichJobsForLeads(
      gate.userId,
      gate.organization.organization_id,
      leadIds
    );
    const latestJobByLead = new Map<string, FullenrichEnrichmentJob>();
    jobs.forEach((job) => {
      (job.lead_ids || []).forEach((leadId: string) => {
        if (leadIds.includes(leadId) && !latestJobByLead.has(leadId)) {
          latestJobByLead.set(leadId, job);
        }
      });
    });

    if (leadIds.some((leadId) => !latestJobByLead.has(leadId))) {
      return sendResponse(
        response,
        409,
        "Enrichment jobs are not ready for all leads yet. Please try again shortly."
      );
    }

    const selectedJobs = [...new Set(latestJobByLead.values())];
    const releaseRequestId = crypto.randomUUID();
    const leadIdsByJob = new Map<string, string[]>();
    leadIds.forEach((leadId) => {
      const job = latestJobByLead.get(leadId);
      if (!job) return;
      leadIdsByJob.set(job.id, [...(leadIdsByJob.get(job.id) || []), leadId]);
    });

    let releaseResult = { complete: false, leadIds: [] as string[] };
    await database.transaction(async (transaction) => {
      const lockedJobs = await FullenrichEnrichmentJob.findAll({
        where: { id: { [Op.in]: selectedJobs.map((job) => job.id) } },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      const activeRequestIds = [
        ...new Set(
          lockedJobs
            .filter((job) => job.release_request_id)
            .map((job) => job.release_request_id as string)
        ),
      ];
      for (const activeRequestId of activeRequestIds) {
        const completed = await completeFullenrichReleaseRequest(
          activeRequestId,
          gate.userId,
          gate.organization.organization_id,
          transaction
        );
        if (!completed.complete) {
          throw new Error("An enrichment release request is already in progress.");
        }
      }

      await Promise.all(
        lockedJobs.map((job) =>
          job.update(
            {
              release_requested_at: new Date(),
              release_request_id: releaseRequestId,
              release_lead_ids: leadIdsByJob.get(job.id) || [],
            },
            { transaction }
          )
        )
      );

      releaseResult = await completeFullenrichReleaseRequest(
        releaseRequestId,
        gate.userId,
        gate.organization.organization_id,
        transaction
      );
    });

    const revealedLeads = releaseResult.complete
      ? await Leads.findAll({
          where: {
            id: { [Op.in]: releaseResult.leadIds },
            owner_id: gate.userId,
          },
        })
      : [];

    return sendResponse(response, 200, "Enrichment release request saved", {
      releaseRequestId,
      complete: releaseResult.complete,
      revealedLeadIds: releaseResult.leadIds,
      pendingLeadIds: releaseResult.complete ? [] : leadIds,
      leads: revealedLeads.map((lead) => lead.toJSON()),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to request enrichment results";
    if (message === "An enrichment release request is already in progress.") {
      return sendResponse(response, 409, message);
    }
    logger.error({ err: error, userId: gate.userId }, "Failed to request enrichment results");
    return sendResponse(response, 500, "Failed to request enrichment results");
  }
};

export const getFullenrichEnrichment = async (request: Request, response: Response) => {
  const gate = await requireFullenrich(request, response);
  if (!gate.ok) return sendResponse(response, gate.status, gate.message);

  try {
    const job = await FullenrichEnrichmentJob.findOne({
      where: {
        enrichment_id: request.params.enrichmentId,
        user_id: gate.userId,
        organization_id: gate.organization.organization_id,
      },
    });
    if (!job) return sendResponse(response, 404, "Fullenrich job not found");

    const result = await fullenrichService.getBulkEnrichment(job.enrichment_id);
    await job.update({
      status: result.data?.status || job.status,
      cost_credits: typeof result.data?.cost?.credits === "number" ? result.data.cost.credits : job.cost_credits,
      result_payload: result.data,
    });
    if (job.release_request_id) {
      await completeFullenrichReleaseRequest(
        job.release_request_id,
        gate.userId,
        gate.organization.organization_id
      );
    }

    const revealedLeadIds = await getRevealedLeadIdSet(gate.userId, job.lead_ids);
    return sendResponse(
      response,
      200,
      "Fullenrich enrichment fetched",
      redactFullenrichResultPayload(result.data, revealedLeadIds)
    );
  } catch (error: any) {
    logger.error(error, "Fullenrich enrichment status failed:");
    return sendResponse(response, error.status || 502, "Fullenrich status request failed", null, error.message);
  }
};

export const getFullenrichJob = async (request: Request, response: Response) => {
  const gate = await requireFullenrich(request, response);
  if (!gate.ok) return sendResponse(response, gate.status, gate.message);

  try {
    const job = await FullenrichEnrichmentJob.findOne({
      where: {
        id: request.params.jobId,
        user_id: gate.userId,
        organization_id: gate.organization.organization_id,
      },
    });

    if (!job) return sendResponse(response, 404, "Fullenrich job not found");

    if (job.release_request_id) {
      await completeFullenrichReleaseRequest(
        job.release_request_id,
        gate.userId,
        gate.organization.organization_id
      );
    }

    const jobLeadIds: string[] = Array.isArray(job.lead_ids)
      ? job.lead_ids.filter((leadId: unknown): leadId is string => typeof leadId === "string")
      : [];
    const allowedLeadIds = new Set<string>(jobLeadIds);
    const [leads, revealedLeadIds] = await Promise.all([
      Leads.findAll({
        attributes: ["id", "email", "phone"],
        where: {
          owner_id: gate.userId,
          id: { [Op.in]: jobLeadIds },
        },
      }),
      getRevealedLeadIdSet(gate.userId, jobLeadIds),
    ]);
    const leadsById = new Map(
      leads.map((lead) => [lead.id, { email: lead.email, phone: lead.phone }])
    );
    const status = String(job.status || "").toUpperCase();
    const requestedFields = getRequestedLeadFields(job, allowedLeadIds).map(
      ({ lead_id: leadId, fields, notRequestedFields }) => ({
        lead_id: leadId,
        fields: Object.fromEntries(
          [
            ...fields.map((field) => [
              field,
              getFieldState(status, leadsById.get(leadId)?.[field]),
            ]),
            ...notRequestedFields.map((field) => [field, "Not searched"]),
          ]
        ),
      })
    );
    const releaseCompleted =
      Boolean(job.release_request_id) &&
      (job.release_lead_ids || []).length > 0 &&
      (job.release_lead_ids || []).every((leadId: string) =>
        revealedLeadIds.has(leadId)
      );

    return sendResponse(response, 200, "Fullenrich job fetched", {
      status: job.status,
      error_message: job.error_message,
      requested_fields: requestedFields,
      release_requested_at: job.release_requested_at,
      release_request_id: job.release_request_id,
      release_lead_ids: job.release_lead_ids,
      release_completed: releaseCompleted,
      released_leads: releaseCompleted
        ? leads
            .filter((lead) => (job.release_lead_ids || []).includes(lead.id))
            .map((lead) => ({
              id: lead.id,
              email: lead.email,
              phone: lead.phone,
            }))
        : [],
      result_payload: redactFullenrichResultPayload(
        job.result_payload,
        revealedLeadIds
      ),
    });
  } catch (error) {
    logger.error({ err: error, userId: gate.userId }, "Fullenrich job lookup failed");
    return sendResponse(response, 500, "Fullenrich job lookup failed");
  }
};

export const getFullenrichJobsForLeads = async (request: Request, response: Response) => {
  const gate = await requireFullenrich(request, response);
  if (!gate.ok) return sendResponse(response, gate.status, gate.message);

  const rawLeadIds = request.query.leadIds;
  if (typeof rawLeadIds !== "string") {
    return sendResponse(response, 400, "leadIds query parameter is required");
  }

  const leadIds = [...new Set(rawLeadIds.split(",").map((leadId) => leadId.trim()).filter(Boolean))];
  if (leadIds.length === 0 || leadIds.length > 100) {
    return sendResponse(response, 400, "leadIds must contain between 1 and 100 lead IDs");
  }

  try {
    const jobs = await FullenrichEnrichmentJob.findAll({
      attributes: [
        "id",
        "lead_ids",
        "status",
        "processed_lead_ids",
        "request_payload",
        "createdAt",
        "release_requested_at",
        "release_request_id",
        "release_lead_ids",
      ],
      where: {
        user_id: gate.userId,
        organization_id: gate.organization.organization_id,
        lead_ids: { [Op.overlap]: leadIds },
      },
      order: [["createdAt", "ASC"]],
    });
    const releaseRequestIds = [
      ...new Set(
        jobs
          .map((job) => job.release_request_id)
          .filter((id): id is string => typeof id === "string")
      ),
    ];
    await Promise.all(
      releaseRequestIds.map((id) =>
        completeFullenrichReleaseRequest(
          id,
          gate.userId,
          gate.organization.organization_id
        )
      )
    );
    const releaseLeadIds = [
      ...new Set([
        ...leadIds,
        ...jobs.flatMap((job) => job.release_lead_ids || []),
      ]),
    ];
    const revealedLeadIds = await getRevealedLeadIdSet(gate.userId, releaseLeadIds);
    const leadRecords = await Leads.findAll({
      attributes: ["id", "email", "phone"],
      where: {
        owner_id: gate.userId,
        id: { [Op.in]: releaseLeadIds },
      },
    });
    const leadsById = new Map(
      leadRecords.map((lead) => [lead.id, { email: lead.email, phone: lead.phone }])
    );

    const result = jobs.map((job) => {
      const jobLeadIds: string[] = Array.isArray(job.lead_ids)
        ? job.lead_ids.filter((leadId: unknown): leadId is string => typeof leadId === "string")
        : [];
      const allowedLeadIds = new Set<string>(
        jobLeadIds.filter((leadId) => leadIds.includes(leadId))
      );
      const status = String(job.status || "").toUpperCase();
      const requestedFields = getRequestedLeadFields(job, allowedLeadIds).map(
        ({ lead_id: leadId, fields, notRequestedFields }) => ({
          lead_id: leadId,
          fields: Object.fromEntries(
            [
              ...fields.map((field) => [
                field,
                getFieldState(status, leadsById.get(leadId)?.[field]),
              ]),
              ...notRequestedFields.map((field) => [field, "Not searched"]),
            ]
          ),
        })
      );

      const releaseCompleted =
        Boolean(job.release_request_id) &&
        (job.release_lead_ids || []).length > 0 &&
        (job.release_lead_ids || []).every((leadId: string) =>
          revealedLeadIds.has(leadId)
        );

      return {
        id: job.id,
        lead_ids: job.lead_ids,
        status: job.status,
        requested_fields: requestedFields,
        createdAt: job.createdAt,
        release_requested_at: job.release_requested_at,
        release_request_id: job.release_request_id,
        release_lead_ids: job.release_lead_ids,
        release_completed: releaseCompleted,
        released_leads: releaseCompleted
          ? leadRecords
              .filter((lead) => (job.release_lead_ids || []).includes(lead.id))
              .map((lead) => ({
                id: lead.id,
                email: lead.email,
                phone: lead.phone,
              }))
          : [],
      };
    });

    return sendResponse(response, 200, "Fullenrich jobs fetched", result);
  } catch (error) {
    logger.error({ err: error, userId: gate.userId }, "Fullenrich jobs lookup failed");
    return sendResponse(response, 500, "Fullenrich jobs lookup failed");
  }
};

export const verifyFullenrichWebhookSignature = (rawBody: Buffer, signature: string | undefined) => {
  if (!signature) return false;
  const apiKey = process.env.FULLENRICH_API_KEY;
  if (!apiKey) return false;

  const expected = crypto.createHmac("sha1", apiKey).update(rawBody).digest("hex");
  const provided = Buffer.from(signature, "hex");
  const calculated = Buffer.from(expected, "hex");
  return provided.length === calculated.length && crypto.timingSafeEqual(provided, calculated);
};

export const fullenrichWebhook = async (request: Request, response: Response) => {
  const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.from(JSON.stringify(request.body || {}));
  const signature = request.header("X-Signature-SHA1");

//   if (!verifyFullenrichWebhookSignature(rawBody, signature)) {
//     traceFullenrichCall({
//       direction: "inbound",
//       operation: "fullenrichWebhook",
//       method: "POST",
//       endpoint: "/v1/fullenrich/webhook",
//       statusCode: 401,
//       success: false,
//       requestPayload: {
//         signaturePresent: Boolean(signature),
//         rawBodyBytes: rawBody.length,
//       },
//       errorMessage: "Invalid Fullenrich webhook signature",
//     });
//     return response.status(401).json({ status: "error", message: "Invalid Fullenrich webhook signature" });
//   }

  try {
    const payload = JSON.parse(rawBody.toString("utf8"));
    const enrichmentId = typeof payload?.id === "string" ? payload.id : null;
    if (!enrichmentId) {
      return response.status(400).json({ status: "error", message: "Missing enrichment id" });
    }

    const job = await FullenrichEnrichmentJob.findOne({ where: { enrichment_id: enrichmentId } });
    if (!job) {
      traceFullenrichCall({
        direction: "inbound",
        operation: "fullenrichWebhook",
        method: "POST",
        endpoint: "/v1/fullenrich/webhook",
        statusCode: 200,
        success: false,
        requestPayload: payload,
        responsePayload: { accepted: true, unknownJob: true },
        errorMessage: "Webhook received for unknown enrichment job",
      });
      logger.warn({ enrichmentId }, "Fullenrich webhook received for unknown enrichment job");
      return response.sendStatus(200);
    }

    const records = Array.isArray(payload?.data) ? payload.data : [];
    const payloadHash = crypto.createHash("sha256").update(rawBody).digest("hex");

    await database.transaction(async (transaction) => {
      const lockedJob = await FullenrichEnrichmentJob.findOne({
        where: { enrichment_id: enrichmentId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!lockedJob) throw new Error("Fullenrich enrichment job disappeared during webhook processing");

      if (lockedJob.webhook_payload_hash === payloadHash) {
        return;
      }

      const processed = new Set<string>(lockedJob.processed_lead_ids || []);

      for (const record of records) {
        const leadId = record?.custom?.lead_id;
        if (typeof leadId !== "string" || !leadId) continue;

        const lead = await Leads.findOne({
          where: { id: leadId, owner_id: lockedJob.user_id },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!lead) continue;

        const { email: workEmail, phone } = extractFullenrichContactValues(record);
        const profile = record?.profile;

        await lead.update({
          ...(workEmail ? { email: workEmail } : {}),
          ...(phone ? { phone } : {}),
          ...(profile?.full_name ? { full_name: profile.full_name } : {}),
          ...(profile?.headline ? { headline: profile.headline } : {}),
          ...(profile?.employment?.current?.title ? { title: profile.employment.current.title } : {}),
        }, { transaction });

        processed.add(leadId);
      }

      await lockedJob.update({
        status: payload?.status || lockedJob.status,
        cost_credits: typeof payload?.cost?.credits === "number" ? payload.cost.credits : lockedJob.cost_credits,
        result_payload: payload,
        webhook_payload_hash: payloadHash,
        processed_lead_ids: [...processed],
      }, { transaction });
      if (lockedJob.release_request_id) {
        await completeFullenrichReleaseRequest(
          lockedJob.release_request_id,
          lockedJob.user_id,
          lockedJob.organization_id,
          transaction
        );
      }
    });

    traceFullenrichCall({
      direction: "inbound",
      operation: "fullenrichWebhook",
      method: "POST",
      endpoint: "/v1/fullenrich/webhook",
      statusCode: 200,
      success: true,
      requestPayload: payload,
      responsePayload: { accepted: true, enrichmentId },
      userId: job.user_id,
      organizationId: job.organization_id,
    });

    return response.sendStatus(200);
  } catch (error: any) {
    traceFullenrichCall({
      direction: "inbound",
      operation: "fullenrichWebhook",
      method: "POST",
      endpoint: "/v1/fullenrich/webhook",
      statusCode: 500,
      success: false,
      responsePayload: null,
      errorMessage: error?.message || String(error),
    });
    logger.error(error, "Fullenrich webhook processing failed:");
    return response.status(500).json({ status: "error", message: "Webhook processing failed" });
  }
};
