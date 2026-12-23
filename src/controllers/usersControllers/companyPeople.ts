import { Request, Response } from "express";
import Companies from "../../models/Companies";
import sendResponse from "../../utils/http/sendResponse";
import logger from "../../logger";
import { fullenrichService } from "../../utils/http/services/fullenrichService";
import { normalizeFullenrichPerson } from "../fullenrich/fullenrichLeadGen";
import { fullenrichSeniority, isFullenrichSeniority } from "../../utils/fullenrichSeniority";
import { isFullenrichEnabledForUser } from "../../utils/fullenrichModule";

const filter = (value: string, exact_match = false) => ({ value, exact_match, exclude: false });

export const searchCompanyPeople = async (request: Request, response: Response) => {
  try {
    if (!request.user?.id || !(await isFullenrichEnabledForUser(request.user.id))) {
      sendResponse(response, 403, "FullEnrich is not enabled for this organization");
      return;
    }
    const company = await Companies.findByPk(request.params.companyId);
    if (!company) {
      sendResponse(response, 404, "Company not found");
      return;
    }

    const page = Number(request.query.page || 1);
    const limit = Number(request.query.limit || 20);
    if (!Number.isSafeInteger(page) || page < 1 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      sendResponse(response, 400, "Page and limit must be positive integers, with limit at most 100.");
      return;
    }
    const offset = (page - 1) * limit;
    if (offset > 10000) {
      sendResponse(response, 400, "FullEnrich search supports pages up to offset 10,000.");
      return;
    }
    const rawDomain = company.primary_domain || company.website_url;
    let domain: string | undefined;
    if (rawDomain) {
      try {
        domain = new URL(rawDomain.includes("://") ? rawDomain : `https://${rawDomain}`).hostname.replace(/^www\./, "");
      } catch {
        sendResponse(response, 422, "This company has an invalid domain and cannot be searched.");
        return;
      }
    }
    if (!company.fullenrich_id && !domain) {
      sendResponse(response, 422, "This company needs a domain before its people can be searched.");
      return;
    }

    const search = String(request.query.search || "").trim();
    const title = String(request.query.title || "").trim();
    const location = String(request.query.location || "").trim();
    const department = String(request.query.department || "").trim();
    const seniorities = String(request.query.seniority || "").split(",").map((value) => value.trim()).filter(Boolean);
    if (seniorities.some((value) => !isFullenrichSeniority(value))) {
      sendResponse(response, 400, "One or more seniority levels are not supported by FullEnrich.");
      return;
    }
    const payload: Record<string, unknown> = {
      limit,
      offset,
      ...(company.fullenrich_id
        ? { current_company_ids: [filter(company.fullenrich_id, true)] }
        : { current_company_domains: [filter(domain!, true)] }),
      ...(search ? { person_names: [filter(search)] } : {}),
      ...(title ? { current_position_titles: [filter(title)] } : {}),
      ...(location ? { person_locations: [filter(location)] } : {}),
      ...(department ? { current_position_job_functions: [filter(department)] } : {}),
      ...(seniorities.length
        ? { current_position_seniority_level: seniorities.map((value) => filter(fullenrichSeniority(value))) }
        : {}),
    };
    const result = await fullenrichService.searchPeople<{
      people?: unknown[];
      metadata?: { total?: number };
    }>(payload);
    if (!Array.isArray(result.data?.people) ||
        typeof result.data.metadata?.total !== "number" ||
        !Number.isFinite(result.data.metadata.total)) {
      throw new Error("FullEnrich returned an invalid people search response.");
    }
    const people = result.data.people.map((person) => normalizeFullenrichPerson(person));
    if (people.some((person) => typeof person.id !== "string" || !person.id)) {
      throw new Error("FullEnrich returned a person without an ID.");
    }
    if (new Set(people.map((person) => person.id)).size !== people.length) {
      throw new Error("FullEnrich returned duplicate people IDs.");
    }
    sendResponse(response, 200, "Company people fetched successfully", {
      people,
      total: result.data.metadata.total,
      page,
      totalPages: Math.max(1, Math.ceil(result.data.metadata.total / limit)),
      source: "fullenrich",
    });
  } catch (error: unknown) {
    logger.error(error, "Error fetching company people");
    sendResponse(response, 500, "Could not search company people", null,
      error instanceof Error ? error.message : "FullEnrich search failed.");
  }
};
