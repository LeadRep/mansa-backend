import { Request, Response } from "express";
import sendResponse from "../../utils/http/sendResponse";
import logger from "../../logger";
import { fullenrichService } from "../../utils/http/services/fullenrichService";
import { fullenrichSeniority, isFullenrichSeniority } from "../../utils/fullenrichSeniority";
import { normalizeFullenrichPerson } from "../fullenrich/fullenrichLeadGen";

const parseInputArray = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean);
  if (typeof value === "string") return value.split(/[\n,]+/).map((item) => item.trim()).filter(Boolean);
  return [];
};

export const generateLeadsAdmin = async (request: Request, response: Response) => {
  try {
    const titles = parseInputArray(request.body?.titles);
    const locations = parseInputArray(request.body?.locations);
    const seniorities = parseInputArray(request.body?.person_seniorities ?? request.body?.personSeniorities);
    const count = Number(request.body?.numberOfLeads ?? 10);
    const similar = request.body?.include_similar_titles ?? request.body?.includeSimilarTitles ?? true;
    if (!titles.length || !locations.length || !Number.isSafeInteger(count) || count < 1 || typeof similar !== "boolean") {
      return sendResponse(response, 400, "Provide titles, locations, and a positive number of leads.");
    }
    if (seniorities.some((value) => !isFullenrichSeniority(value))) {
      return sendResponse(response, 400, "One or more seniority levels are not supported by FullEnrich.");
    }

    const filter = (value: string, exact_match = false) => ({ value, exact_match, exclude: false });
    const records: Array<Record<string, unknown>> = [];
    const seenIds = new Set<string>();
    const cursors = new Set<string>();
    let searchAfter: string | undefined;
    let offset = 0;
    while (records.length < count) {
      const result = await fullenrichService.searchPeople<{
        people?: unknown[];
        metadata?: { total?: number; search_after?: string };
      }>({
        limit: Math.min(100, count - records.length),
        ...(searchAfter ? { search_after: searchAfter } : { offset }),
        current_position_titles: titles.map((value) => filter(value, !similar)),
        current_company_headquarters: locations.map((value) => filter(value)),
        ...(seniorities.length
          ? { current_position_seniority_level: seniorities.map((value) => filter(fullenrichSeniority(value))) }
          : {}),
      });
      if (!Array.isArray(result.data?.people)) throw new Error("FullEnrich returned an invalid people search response.");
      const people = result.data.people;
      for (const raw of people) {
        const person = normalizeFullenrichPerson(raw);
        if (typeof person.id !== "string" || !person.id) throw new Error("FullEnrich returned a person without an ID.");
        if (seenIds.has(person.id)) continue;
        seenIds.add(person.id);
        const company = person.organization;
        records.push({
          id: person.id,
          Name: person.full_name || "",
          Title: person.title || "",
          "Company Name": company.name || "",
          Website: company.website || "",
          "E-mail": "",
          "Phone number": "",
          Location: [person.city, person.state, person.country].filter(Boolean).join(", "),
          Industry: company.industry || "",
          "Linkedin profile": person.linkedin_url || "",
          first_name: person.first_name,
          last_name: person.last_name,
          domain: company.domain,
        });
      }
      if (!people.length || records.length >= count) break;
      offset += people.length;
      const next = result.data.metadata?.search_after;
      if (typeof next === "string" && next && !cursors.has(next)) {
        cursors.add(next);
        searchAfter = next;
      } else {
        searchAfter = undefined;
        const total = result.data.metadata?.total;
        if (offset > 10000 || typeof total !== "number" || offset >= total || next) break;
      }
    }
    return sendResponse(response, 200, "Lead profiles found", records.slice(0, count));
  } catch (error: unknown) {
    logger.error(error, "Error searching admin leads");
    return sendResponse(response, 500, "Could not search leads");
  }
};
