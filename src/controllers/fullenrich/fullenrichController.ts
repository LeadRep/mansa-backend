import { Request, Response } from "express";
import crypto from "crypto";
import sendResponse from "../../utils/http/sendResponse";
import logger from "../../logger";
import { isFullenrichEnabledForUser, getUserFullenrichOrganization } from "../../utils/fullenrichModule";
import { fullenrichService } from "../../utils/http/services/fullenrichService";
import FullenrichEnrichmentJob from "../../models/FullenrichEnrichmentJob";
import Users from "../../models/Users";
import FullenrichApiTrace from "../../models/FullenrichApiTrace";
import { traceFullenrichCall } from "../../utils/fullEnrichTrace";
import { database } from "../../configs/database/database";
import { Leads } from "../../models/Leads";
import { CANONICAL_INDUSTRIES } from "../../utils/fullenrichEnums";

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

    const payload = {
      name: request.body?.name || `Fullenrich enrichment ${new Date().toISOString()}`,
      webhook_url: process.env.FULLENRICH_WEBHOOK_URL,
      webhook_events: request.body?.webhook_events,
      data,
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

    return sendResponse(response, 200, "Fullenrich enrichment fetched", result.data);
  } catch (error: any) {
    logger.error(error, "Fullenrich enrichment status failed:");
    return sendResponse(response, error.status || 502, "Fullenrich status request failed", null, error.message);
  }
};

export const getFullenrichJob = async (request: Request, response: Response) => {
  const gate = await requireFullenrich(request, response);
  if (!gate.ok) return sendResponse(response, gate.status, gate.message);

  const job = await FullenrichEnrichmentJob.findOne({
    where: {
      id: request.params.jobId,
      user_id: gate.userId,
      organization_id: gate.organization.organization_id,
    },
  });

  if (!job) return sendResponse(response, 404, "Fullenrich job not found");
  return sendResponse(response, 200, "Fullenrich job fetched", job);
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
        if (typeof leadId !== "string" || !leadId || processed.has(leadId)) continue;

        const lead = await Leads.findOne({
          where: { id: leadId, owner_id: lockedJob.user_id },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!lead) continue;

        const workEmail = record?.contact_info?.most_probable_work_email?.email;
        const phone = record?.contact_info?.most_probable_phone?.number;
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
