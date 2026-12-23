import { Request, Response } from "express";
import crypto from "crypto";
import { Op } from "sequelize";
import sendResponse from "../../utils/http/sendResponse";
import logger from "../../logger";
import { isFullenrichEnabledForUser, getUserFullenrichOrganization } from "../../utils/fullenrichModule";
import { fullenrichService } from "../../utils/http/services/fullenrichService";
import FullenrichEnrichmentJob from "../../models/FullenrichEnrichmentJob";
import Users from "../../models/Users";
import { CustomerPref, LeadsGenerationStatus } from "../../models/CustomerPref";
import FullenrichApiTrace from "../../models/FullenrichApiTrace";
import { traceFullenrichCall } from "../../utils/fullEnrichTrace";
import { database } from "../../configs/database/database";
import { LeadStatus, Leads } from "../../models/Leads";
import { CANONICAL_INDUSTRIES } from "../../utils/fullenrichEnums";
import { CANONICAL_INDUSTRIES as FULLENRICH_INDUSTRIES } from "../../utils/fullenrichIndustries";
import { FULLENRICH_COMPANY_TYPES, FULLENRICH_FUNCTIONS } from "../../utils/fullenrichFilterValues";
import {
  getFullenrichManagedLeadIdSet,
  getRevealedLeadIdSet,
} from "../../utils/revealedLeadContacts";
import {
  completeFullenrichReleaseRequest,
  failedJobStatuses,
  getLatestFullenrichJobsForLeads,
  successfulJobStatuses,
} from "../../utils/fullenrichRelease";
import { isFullenrichPhoneEnrichmentDisabled } from "../../utils/fullenrichConfig";
import {
  getFullenrichResultRecords,
  ingestFullenrichResult,
  refreshPendingFullenrichJob,
  startPendingFullenrichJob,
  isValidFullenrichContact,
} from "../../utils/fullenrichIngestion";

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
  value: string | null | undefined,
  resultsIngested: boolean
): string => {
  if (!isMissingContactValue(value)) return "Found";
  if (status === "NOT_STARTED" || status === "SUPERSEDED") return "Not searched";
  if (failedJobStatuses.has(status)) return "Failed";
  if (successfulJobStatuses.has(status) && resultsIngested) return "Not found";
  return "Searching";
};

const redactFullenrichResultPayload = (
  payload: unknown,
  revealedLeadIds: Set<string>
) => {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }
  const result = payload as Record<string, unknown>;
  const data = (getFullenrichResultRecords(payload) || []).filter((record) => {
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

export const getFullenrichIndustries = async (request: Request, response: Response) =>
  sendResponse(response, 200, "Fullenrich industries fetched",
    request.query.scope === "fullenrich" ? FULLENRICH_INDUSTRIES : CANONICAL_INDUSTRIES);

export const getFullenrichFilterValues = async (_request: Request, response: Response) =>
  sendResponse(response, 200, "Fullenrich filter values fetched", {
    functions: FULLENRICH_FUNCTIONS,
    companyTypes: FULLENRICH_COMPANY_TYPES,
  });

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

    const managedLeadIds = leadIds.filter((leadId) => latestJobByLead.has(leadId));
    if (managedLeadIds.length < leadIds.length) {
      const missingLeadIds = leadIds.filter((leadId) => !latestJobByLead.has(leadId));
      const otherManagedLeadIds = await getFullenrichManagedLeadIdSet(gate.userId, missingLeadIds);
      if (otherManagedLeadIds.size > 0) {
        return sendResponse(response, 409, "Some leads have enrichment jobs in another organization.");
      }
      const currentPref = await CustomerPref.findOne({ where: { userId: gate.userId } });
      if (currentPref?.leadsGenerationStatus === LeadsGenerationStatus.ONGOING) {
        return sendResponse(response, 409, "Lead generation is still in progress. Please try again shortly.");
      }
    }

    if (managedLeadIds.length === 0) {
      return sendResponse(response, 200, "No enrichment results to release", {
        releaseRequestId: null,
        complete: true,
        revealedLeadIds: [],
        pendingLeadIds: [],
        leads: [],
      });
    }

    const selectedJobs = [...new Set(latestJobByLead.values())];
    const releaseRequestId = crypto.randomUUID();
    const leadIdsByJob = new Map<string, string[]>();
    managedLeadIds.forEach((leadId) => {
      const job = latestJobByLead.get(leadId);
      if (!job) return;
      leadIdsByJob.set(job.id, [...(leadIdsByJob.get(job.id) || []), leadId]);
    });

    let releaseResult = { complete: false, leadIds: [] as string[] };
    const jobsToStart: FullenrichEnrichmentJob[] = [];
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

      const prepared: Array<{ job: FullenrichEnrichmentJob; contact: Record<string, unknown>; leadId: string }> = [];
      for (const job of lockedJobs) {
        const selectedLeadIds = leadIdsByJob.get(job.id) || [];
        if (job.status !== "NOT_STARTED") {
          await job.update({
            release_requested_at: new Date(),
            release_request_id: releaseRequestId,
            release_lead_ids: selectedLeadIds,
          }, { transaction });
          continue;
        }
        const data = job.request_payload?.data;
        const contact: unknown = Array.isArray(data) && data.length === 1 ? data[0] : undefined;
        const custom = isValidFullenrichContact(contact) &&
          typeof contact.custom === "object" && contact.custom !== null && !Array.isArray(contact.custom)
          ? contact.custom as Record<string, unknown> : undefined;
        if (selectedLeadIds.length !== 1 || !isValidFullenrichContact(contact) || custom?.lead_id !== selectedLeadIds[0]) {
          await job.update({
            status: "FAILED",
            error_message: "This lead does not have enough information for enrichment.",
            release_requested_at: new Date(),
            release_request_id: releaseRequestId,
            release_lead_ids: selectedLeadIds,
          }, { transaction });
          continue;
        }
        prepared.push({ job, contact, leadId: selectedLeadIds[0] });
      }

      if (prepared.length) {
        const jobId = crypto.randomUUID();
        const name = `Lead generation enrichment ${gate.userId} [job:${jobId}]`;
        const data = prepared.map(({ contact }) => ({
          ...contact,
          custom: { ...(contact.custom as Record<string, unknown>), job_id: jobId },
        }));
        const batch = await FullenrichEnrichmentJob.create({
          id: jobId,
          user_id: gate.userId,
          organization_id: gate.organization.organization_id,
          lead_ids: prepared.map(({ leadId }) => leadId),
          enrichment_id: `starting-${crypto.randomUUID()}`,
          name,
          status: "PENDING_START",
          request_payload: { name, data },
          release_requested_at: new Date(),
          release_request_id: releaseRequestId,
          release_lead_ids: prepared.map(({ leadId }) => leadId),
        }, { transaction });
        await Promise.all(prepared.map(({ job }) => job.update({ status: "SUPERSEDED" }, { transaction })));
        jobsToStart.push(batch);
      }

      releaseResult = await completeFullenrichReleaseRequest(
        releaseRequestId,
        gate.userId,
        gate.organization.organization_id,
        transaction
      );
    });

    await Promise.all(jobsToStart.map((job) => startPendingFullenrichJob(job)));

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
      pendingLeadIds: releaseResult.complete ? [] : managedLeadIds,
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
    await ingestFullenrichResult(job.id, result.data);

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

    const releaseResult = job.release_request_id
      ? await completeFullenrichReleaseRequest(
          job.release_request_id,
          gate.userId,
          gate.organization.organization_id
        )
      : null;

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
              getFieldState(status, leadsById.get(leadId)?.[field], Boolean(job.results_ingested_at)),
            ]),
            ...notRequestedFields.map((field) => [field, "Not searched"]),
          ]
        ),
      })
    );
    const releaseCompleted =
      Boolean(releaseResult?.complete) &&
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
    let jobs = await FullenrichEnrichmentJob.findAll({
      attributes: [
        "id",
        "enrichment_id",
        "lead_ids",
        "status",
        "processed_lead_ids",
        "results_ingested_at",
        "last_result_poll_at",
        "request_payload",
        "createdAt",
        "updatedAt",
        "error_message",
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
    const pollErrors = new Set<string>();
    jobs = await Promise.all(jobs.map(async (job) => {
      try {
        return await refreshPendingFullenrichJob(job) ? job.reload() : job;
      } catch (error) {
        pollErrors.add(job.id);
        logger.error({ err: error, jobId: job.id }, "Fullenrich result recovery failed");
        return job.reload();
      }
    }));
    const releaseRequestIds = [
      ...new Set(
        jobs
          .map((job) => job.release_request_id)
          .filter((id): id is string => typeof id === "string")
      ),
    ];
    const releases = await Promise.all(
      releaseRequestIds.map((id) =>
        completeFullenrichReleaseRequest(
          id,
          gate.userId,
          gate.organization.organization_id
        )
      )
    );
    const completedReleaseIds = new Set(
      releaseRequestIds.filter((_, index) => releases[index].complete)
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
                getFieldState(status, leadsById.get(leadId)?.[field], Boolean(job.results_ingested_at)),
              ]),
              ...notRequestedFields.map((field) => [field, "Not searched"]),
            ]
          ),
        })
      );

      const releaseCompleted =
        completedReleaseIds.has(job.release_request_id) &&
        (job.release_lead_ids || []).length > 0 &&
        (job.release_lead_ids || []).every((leadId: string) =>
          revealedLeadIds.has(leadId)
        );

      return {
        id: job.id,
        lead_ids: job.lead_ids,
        status: job.status,
        error_message: job.error_message,
        result_poll_failed: pollErrors.has(job.id),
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

const getCorrelatedFullenrichJob = (
  payload: unknown
): { id: string; name?: string } | undefined => {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return undefined;
  const name = (payload as Record<string, unknown>).name;
  if (typeof name === "string") {
    const match = name.match(/\[job:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]$/i);
    if (match) return { id: match[1], name };
  }

  const records = getFullenrichResultRecords(payload);
  if (!records?.length) return undefined;

  const jobIds = records.map((record) => {
    if (typeof record !== "object" || record === null || Array.isArray(record)) return undefined;
    const custom = (record as Record<string, unknown>).custom;
    if (typeof custom !== "object" || custom === null || Array.isArray(custom)) return undefined;
    return (custom as Record<string, unknown>).job_id;
  });
  const jobId = jobIds[0];
  if (
    typeof jobId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId) ||
    jobIds.some((id) => id !== jobId)
  ) return undefined;
  return { id: jobId };
};

export const fullenrichWebhook = async (request: Request, response: Response) => {
  const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.from(JSON.stringify(request.body || {}));
  const signature = request.header("X-Signature-SHA1");

  if (!verifyFullenrichWebhookSignature(rawBody, signature)) {
    traceFullenrichCall({
      direction: "inbound",
      operation: "fullenrichWebhook",
      method: "POST",
      endpoint: "/v1/fullenrich/webhook",
      statusCode: 401,
      success: false,
      requestPayload: {
        signaturePresent: Boolean(signature),
        rawBodyBytes: rawBody.length,
      },
      errorMessage: "Invalid Fullenrich webhook signature",
    });
    return response.status(401).json({ status: "error", message: "Invalid Fullenrich webhook signature" });
  }

  try {
    const payload = JSON.parse(rawBody.toString("utf8"));
    const enrichmentId = typeof payload?.id === "string" ? payload.id : null;
    if (!enrichmentId) {
      return response.status(400).json({ status: "error", message: "Missing enrichment id" });
    }

    let job = await FullenrichEnrichmentJob.findOne({ where: { enrichment_id: enrichmentId } });
    // Only signed payload fields may bind an unknown provider ID to a starting job.
    if (!job) {
      const correlation = getCorrelatedFullenrichJob(payload);
      if (correlation) {
        const candidate = await FullenrichEnrichmentJob.findByPk(correlation.id);
        if (candidate && (!correlation.name || candidate.name === correlation.name)) {
          job = candidate;
        }
      }
    }
    if (!job) {
      traceFullenrichCall({
        direction: "inbound",
        operation: "fullenrichWebhook",
        method: "POST",
        endpoint: "/v1/fullenrich/webhook",
        statusCode: 503,
        success: false,
        requestPayload: payload,
        responsePayload: { accepted: false, unknownJob: true },
        errorMessage: "Webhook received for unknown enrichment job",
      });
      logger.warn({ enrichmentId }, "Fullenrich webhook received for unknown enrichment job");
      return response.sendStatus(503);
    }

    const payloadHash = crypto.createHash("sha256").update(rawBody).digest("hex");
    await ingestFullenrichResult(job.id, payload, payloadHash, enrichmentId);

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
