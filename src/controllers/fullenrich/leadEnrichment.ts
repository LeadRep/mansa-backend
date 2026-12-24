import crypto from "crypto";
import { Request, Response } from "express";
import { Op } from "sequelize";
import { database } from "../../configs/database/database";
import logger from "../../logger";
import { CustomerPref, LeadsGenerationStatus } from "../../models/CustomerPref";
import FullenrichEnrichmentJob from "../../models/FullenrichEnrichmentJob";
import { LeadStatus, Leads } from "../../models/Leads";
import Users from "../../models/Users";
import { isFullenrichPhoneEnrichmentDisabled } from "../../utils/fullenrichConfig";
import { isValidFullenrichContact, startPendingFullenrichJob } from "../../utils/fullenrichIngestion";
import {
  completeFullenrichReleaseRequest,
  failedJobStatuses,
  getLatestFullenrichJobsForLeads,
  successfulJobStatuses,
} from "../../utils/fullenrichRelease";
import { getFullenrichManagedLeadIdSet } from "../../utils/revealedLeadContacts";
import sendResponse from "../../utils/http/sendResponse";
import { requireFullenrich } from "./fullenrichController";

const PROVIDER_FIELDS = { email: "contact.work_emails", phone: "contact.phones" } as const;
type Field = keyof typeof PROVIDER_FIELDS;
/** Standard FullEnrich prices per value found. Custom plans can differ. */
const CREDITS: Record<Field, number> = { email: 1, phone: 10 };

type FieldStatus = "none" | "pending" | "done" | "failed" | "unknown";

const getContact = (job: FullenrichEnrichmentJob, leadId: string): Record<string, any> | undefined => {
  const data = job.request_payload?.data;
  return Array.isArray(data) ? data.find((contact: any) => contact?.custom?.lead_id === leadId) : undefined;
};

/** What a job says about one field of one lead. "none" means it never searched for it. */
const getJobFieldStatus = (job: FullenrichEnrichmentJob, leadId: string, field: Field): FieldStatus => {
  const status = String(job.status || "").toUpperCase();
  if (status === "NOT_STARTED" || status === "SUPERSEDED") return "none";
  // Jobs saved without their request searched for both.
  const requested = getContact(job, leadId)?.enrich_fields;
  if (Array.isArray(requested) && !requested.includes(PROVIDER_FIELDS[field])) return "none";
  if ((job.processed_lead_ids || []).includes(leadId)) return "done";
  if (status === "UNKNOWN") return "unknown";
  if (failedJobStatuses.has(status)) return "failed";
  return successfulJobStatuses.has(status) && job.results_ingested_at ? "done" : "pending";
};

export const getEnrichmentOptions = async (request: Request, response: Response) => {
  const gate = await requireFullenrich(request, response);
  if (!gate.ok) return sendResponse(response, gate.status, gate.message);
  return sendResponse(response, 200, "Enrichment options fetched", {
    fields: isFullenrichPhoneEnrichmentDisabled() ? ["email"] : ["email", "phone"],
    credits: CREDITS,
  });
};

/**
 * Requests the email, phone or both for some of the user's current leads.
 * Only values never searched for, or whose search failed, are sent to
 * FullEnrich; the others are shown as soon as they are known.
 */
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
  const rawFields: unknown = request.body?.fields ?? ["email"];
  if (!Array.isArray(rawFields) || !rawFields.length || rawFields.some((field) => field !== "email" && field !== "phone")) {
    return sendResponse(response, 400, "fields must contain email, phone or both");
  }
  if (rawFields.includes("phone") && isFullenrichPhoneEnrichmentDisabled()) {
    return sendResponse(response, 400, "Phone enrichment is turned off");
  }
  const leadIds = [...new Set(rawLeadIds as string[])];
  const fields = (["email", "phone"] as const).filter((field) => rawFields.includes(field));
  const organizationId = gate.organization.organization_id;

  try {
    const [user, customerPref] = await Promise.all([
      Users.findByPk(gate.userId, { attributes: ["subscriptionName"] }),
      CustomerPref.findOne({ where: { userId: gate.userId } }),
    ]);
    const currentLeads = await Leads.findAll({
      attributes: ["id", "email", "phone"],
      where: { owner_id: gate.userId, status: LeadStatus.NEW },
      order: [["createdAt", "DESC"]],
      limit: user?.subscriptionName || customerPref?.subscriptionName ? 20 : 10,
    });
    const leadById = new Map(currentLeads.map((lead) => [lead.id, lead]));
    if (leadIds.some((leadId) => !leadById.has(leadId))) {
      return sendResponse(response, 400, "Enrichment can only be requested for current leads");
    }

    const releaseRequestId = crypto.randomUUID();
    const pendingLeadIds = new Set<string>();
    const skippedLeadIds = new Set<string>();
    const revealedLeadIds = new Set<string>();
    let jobToStart: FullenrichEnrichmentJob | null = null;

    const refusal = await database.transaction(async (transaction) => {
      // One request at a time per user, so a double click cannot pay twice.
      await Users.findByPk(gate.userId, {
        attributes: ["id"], transaction, lock: transaction.LOCK.NO_KEY_UPDATE,
      });
      const jobs = await getLatestFullenrichJobsForLeads(gate.userId, organizationId, leadIds, transaction);
      const jobsByLead = new Map(
        leadIds.map((leadId) => [leadId, jobs.filter((job) => (job.lead_ids || []).includes(leadId))])
      );

      const joblessLeadIds = leadIds.filter((leadId) => !jobsByLead.get(leadId)?.length);
      if (joblessLeadIds.length) {
        if ((await getFullenrichManagedLeadIdSet(gate.userId, joblessLeadIds)).size) {
          return "Some leads have enrichment jobs in another organization.";
        }
        if (customerPref?.leadsGenerationStatus === LeadsGenerationStatus.ONGOING) {
          return "Lead generation is still in progress. Please try again shortly.";
        }
      }

      const contacts: Array<Record<string, any>> = [];
      const leadIdsToShow = new Map<FullenrichEnrichmentJob, Set<string>>();
      const show = (job: FullenrichEnrichmentJob, leadId: string) =>
        leadIdsToShow.set(job, (leadIdsToShow.get(job) ?? new Set<string>()).add(leadId));
      const supersededDrafts: FullenrichEnrichmentJob[] = [];

      for (const leadId of leadIds) {
        const leadJobs = jobsByLead.get(leadId) ?? [];
        if (!leadJobs.length) continue;
        const toSearch: Field[] = [];
        for (const field of fields) {
          const job = leadJobs.find((candidate) => getJobFieldStatus(candidate, leadId, field) !== "none");
          const status = job ? getJobFieldStatus(job, leadId, field) : "none";
          if (job && (status === "pending" || status === "done")) {
            show(job, leadId);
            if (status === "pending") pendingLeadIds.add(leadId);
          } else if (status === "unknown") {
            // FullEnrich may have accepted and charged it, so it is not sent again.
            skippedLeadIds.add(leadId);
          } else {
            toSearch.push(field);
          }
        }
        if (!toSearch.length) continue;

        const draft = leadJobs.find((job) => job.status === "NOT_STARTED");
        const contact = leadJobs.map((job) => getContact(job, leadId)).find(isValidFullenrichContact);
        if (!contact) {
          skippedLeadIds.add(leadId);
          await draft?.update({
            status: "FAILED",
            error_message: "This lead does not have enough information for enrichment.",
            release_requested_at: new Date(),
            release_request_id: releaseRequestId,
            release_lead_ids: [leadId],
          }, { transaction });
          continue;
        }
        contacts.push({ ...contact, enrich_fields: toSearch.map((field) => PROVIDER_FIELDS[field]) });
        pendingLeadIds.add(leadId);
        if (draft) supersededDrafts.push(draft);
      }

      if (contacts.length) {
        const jobId = crypto.randomUUID();
        const name = `Lead generation enrichment ${gate.userId} [job:${jobId}]`;
        const requestedLeadIds = contacts.map((contact) => contact.custom.lead_id as string);
        jobToStart = await FullenrichEnrichmentJob.create({
          id: jobId,
          user_id: gate.userId,
          organization_id: organizationId,
          lead_ids: requestedLeadIds,
          enrichment_id: `starting-${crypto.randomUUID()}`,
          name,
          status: "PENDING_START",
          request_payload: {
            name,
            data: contacts.map((contact) => ({ ...contact, custom: { ...contact.custom, job_id: jobId } })),
          },
          release_requested_at: new Date(),
          release_request_id: releaseRequestId,
          release_lead_ids: requestedLeadIds,
        }, { transaction });
        for (const draft of supersededDrafts) await draft.update({ status: "SUPERSEDED" }, { transaction });
      }

      const releaseIds = new Set<string>();
      for (const [job, ids] of leadIdsToShow) {
        const releaseId: string = job.release_request_id ?? releaseRequestId;
        await job.update({
          release_requested_at: job.release_requested_at ?? new Date(),
          release_request_id: releaseId,
          release_lead_ids: [...new Set([...(job.release_lead_ids || []), ...ids])],
        }, { transaction });
        releaseIds.add(releaseId);
      }
      for (const releaseId of releaseIds) {
        const { leadIds: ready } = await completeFullenrichReleaseRequest(
          releaseId, gate.userId, organizationId, transaction
        );
        ready.filter((leadId) => leadIds.includes(leadId)).forEach((leadId) => revealedLeadIds.add(leadId));
      }
      return null;
    });
    if (refusal) return sendResponse(response, 409, refusal);

    if (jobToStart) await startPendingFullenrichJob(jobToStart);

    const revealedLeads = revealedLeadIds.size
      ? await Leads.findAll({ where: { id: { [Op.in]: [...revealedLeadIds] }, owner_id: gate.userId } })
      : [];
    return sendResponse(response, 200, "Enrichment request saved", {
      releaseRequestId,
      complete: pendingLeadIds.size === 0,
      revealedLeadIds: [...revealedLeadIds],
      pendingLeadIds: [...pendingLeadIds],
      skippedLeadIds: [...skippedLeadIds],
      leads: revealedLeads.map((lead) => lead.toJSON()),
    });
  } catch (error) {
    logger.error({ err: error, userId: gate.userId }, "Failed to request enrichment results");
    return sendResponse(response, 500, "Failed to request enrichment results");
  }
};
