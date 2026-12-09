import { CustomerPref, LeadsGenerationStatus } from "../../models/CustomerPref";
import { Leads, LeadStatus } from "../../models/Leads";
import Users from "../../models/Users";
import logger from "../../logger";
import { fullenrichService } from "../../utils/http/services/fullenrichService";
import { isFullenrichEnabledForUser } from "../../utils/fullenrichModule";
import { emitLeadUpdate, emitLeadGenerationStatus, emitLeadExpansionPrompt } from "../../utils/socket";
import { evaluateLeads } from "../leadGenV2/evaluateLeads";
import { buildUserLeads } from "../leadGenV2/buildUserLeads";
import { getLeadGenLogger } from "../../utils/leadGenLogger";

const uniqueStrings = (values: unknown[]): string[] => {
  const result: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed && !result.includes(trimmed)) result.push(trimmed);
  }
  return result;
};

const toFilterValues = (values: string[], exactMatch = false) =>
  values.map((value) => ({ value, exact_match: exactMatch, exclude: false }));

export const buildFullenrichSearchPayload = (customerPref: CustomerPref) => {
  const icp = (customerPref.ICP || {}) as Record<string, any>;
  const bp = (customerPref.BP || {}) as Record<string, any>;

  const payload: Record<string, any> = { limit: 100, offset: 0 };

  const titles = uniqueStrings([
    bp.role,
    bp.occupation,
    ...(Array.isArray(bp.responsibilities) ? bp.responsibilities : []),
  ]);
  if (titles.length) payload.current_position_titles = toFilterValues(titles);

  const locations = uniqueStrings([
    bp.locations,
    icp.geographical_focus,
  ]);
  if (locations.length) payload.person_locations = toFilterValues(locations);

  const seniorities = uniqueStrings([
    bp.buying_power,
  ]).filter((value) => /owner|founder|c.?level|partner|vp|head|director|senior|manager|entry/i.test(value));
  if (seniorities.length) payload.current_position_seniority_level = toFilterValues(seniorities);

  return payload;
};

const normalizeFullenrichPerson = (person: any) => {
  const currentEmployment = person?.employment?.current;
  const currentCompany = currentEmployment?.company || {};
  const companyLocation = currentCompany?.locations?.headquarters || {};
  const professionalNetwork = person?.social_profiles?.professional_network || {};

  return {
    id: person.id,
    first_name: person.first_name || null,
    last_name: person.last_name || null,
    name: person.full_name || null,
    full_name: person.full_name || null,
    linkedin_url: professionalNetwork.url || null,
    title: currentEmployment?.title || null,
    headline: person.headline || null,
    photo_url: null,
    email: null,
    phone: null,
    organization: {
      id: currentCompany.id || null,
      name: currentCompany.name || null,
      domain: currentCompany.domain || null,
      website: currentCompany.website || null,
      industry: currentCompany.industry?.main_industry || null,
      estimated_num_employees: currentCompany.headcount || null,
    },
    departments: null,
    state: person.location?.region || companyLocation.region || null,
    city: person.location?.city || companyLocation.city || null,
    country: person.location?.country || companyLocation.country || null,
  };
};

export const fullenrichLeadGen = async (
  userId: string,
  totalLeads: number,
  restart?: boolean,
  expand?: boolean
) => {
  const log = getLeadGenLogger();
  const startedAt = Date.now();

  try {
    if (!(await isFullenrichEnabledForUser(userId))) {
      throw new Error("Fullenrich is not enabled for this organization");
    }

    const customerPref = await CustomerPref.findOne({ where: { userId } });
    if (!customerPref) {
      emitLeadGenerationStatus(userId, {
        status: "failed",
        message: "Buyer profile not configured. Please set up your ICP/BP.",
      });
      return null;
    }

    const user = await Users.findByPk(userId, {
      attributes: ["firstName", "lastName", "companyName", "subscriptionName", "organization_id"],
    });

    const existing = await Leads.findAll({
      where: { owner_id: userId },
      attributes: ["external_id"],
    });

    customerPref.leadsGenerationStatus = LeadsGenerationStatus.ONGOING;
    await customerPref.save();

    if (restart) {
      await Leads.update(
        { status: LeadStatus.VIEWED },
        { where: { owner_id: userId, status: LeadStatus.NEW } }
      );
    }

    const existingIds = new Set(
      existing.map((lead) => lead.external_id).filter((id): id is string => Boolean(id))
    );
    const collectedIds = new Set<string>();
    const people: any[] = [];

    let searchAfter: string | undefined;
    const seenCursors = new Set<string>();
    const maxSearchPages = 20;

    for (let page = 0; people.length < totalLeads && page < maxSearchPages; page++) {
      const payload = buildFullenrichSearchPayload(customerPref);
      if (searchAfter) payload.search_after = searchAfter;
      payload.limit = Math.min(100, Math.max(totalLeads - people.length, 10));

      const response = await fullenrichService.searchPeople(payload);
      const rawPeople = Array.isArray(response.data?.people) ? response.data.people : [];

      if (!rawPeople.length) break;

      for (const rawPerson of rawPeople) {
        if (people.length >= totalLeads) break;
        const normalized = normalizeFullenrichPerson(rawPerson);
        if (!normalized.id || existingIds.has(normalized.id) || collectedIds.has(normalized.id)) continue;

        collectedIds.add(normalized.id);
        people.push(normalized);
      }

      const nextCursor = response.data?.metadata?.search_after;
      if (typeof nextCursor !== "string" || !nextCursor || nextCursor === searchAfter) break;
      if (seenCursors.has(nextCursor)) break;
      seenCursors.add(nextCursor);
      searchAfter = nextCursor;
    }

    log.info({ provider: "fullenrich", found: people.length, requested: totalLeads }, "Fullenrich lead search completed");

    if (!people.length) {
      customerPref.leadsGenerationStatus = LeadsGenerationStatus.COMPLETED;
      await customerPref.save();
      const message = "No lead found, please update buyer persona";
      emitLeadGenerationStatus(userId, { status: "completed", message, foundCount: 0 });
      if (!expand) {
        emitLeadExpansionPrompt(userId, { missingCount: totalLeads, foundCount: 0, totalLeads });
      }
      return { leads: [], message, needsExpansion: !expand, missingCount: totalLeads };
    }

    const senderProfile = {
      firstName: user?.firstName || null,
      lastName: user?.lastName || null,
      companyName: user?.companyName || null,
    };

    const evaluationResults = await evaluateLeads(customerPref, people, senderProfile);
    const scoredLeads = buildUserLeads(userId, people, evaluationResults, customerPref, senderProfile);

    const hasSubscription = Boolean(user?.subscriptionName || (customerPref as any).subscriptionName);
    const maxAllowedLeads = hasSubscription ? 20 : 10;
    const currentNewLeadsCount = await Leads.count({
      where: { owner_id: userId, status: LeadStatus.NEW },
    });
    const remainingSlots = Math.max(0, maxAllowedLeads - currentNewLeadsCount);
    const leadsToCreate = remainingSlots > 0 ? scoredLeads.slice(0, remainingSlots) : [];

    const createdLeads = await Leads.bulkCreate(leadsToCreate, { returning: true });

    customerPref.leadsGenerationStatus = LeadsGenerationStatus.COMPLETED;
    await customerPref.save();

    if (createdLeads.length) {
      emitLeadUpdate(userId, { leadIds: createdLeads.map((lead) => lead.id) });
    }

    const needsExpansion = !expand && remainingSlots > 0 && createdLeads.length < totalLeads;
    if (needsExpansion) {
      emitLeadExpansionPrompt(userId, {
        missingCount: totalLeads - createdLeads.length,
        foundCount: createdLeads.length,
        totalLeads,
      });
    }

    log.info(
      { provider: "fullenrich", created: createdLeads.length, durationMs: Date.now() - startedAt },
      "Fullenrich lead generation completed"
    );

    return {
      leads: createdLeads,
      message: createdLeads.length ? undefined : "No lead found, please update buyer persona",
      needsExpansion,
      missingCount: needsExpansion ? totalLeads - createdLeads.length : 0,
    };
  } catch (error: any) {
    await CustomerPref.update(
      { leadsGenerationStatus: LeadsGenerationStatus.FAILED },
      { where: { userId } }
    );
    logger.error(error, "Fullenrich lead generation failed:");
    emitLeadGenerationStatus(userId, {
      status: "failed",
      message: error?.message || "Fullenrich lead generation failed",
    });
    throw error;
  }
};
