import crypto from "crypto";
import { isDeepStrictEqual } from "util";
import { Op, Transaction } from "sequelize";
import { database } from "../../configs/database/database";
import { CustomerPref, FullenrichSearchState, LeadsGenerationStatus } from "../../models/CustomerPref";
import { Leads, LeadStatus } from "../../models/Leads";
import Users from "../../models/Users";
import logger from "../../logger";
import { fullenrichService } from "../../utils/http/services/fullenrichService";
import { isFullenrichEnabledForUser } from "../../utils/fullenrichModule";
import { emitLeadUpdate, emitLeadGenerationStatus, emitLeadExpansionPrompt } from "../../utils/socket";
import { evaluateLeads } from "../leadGenV2/evaluateLeads";
import { buildUserLeads } from "../leadGenV2/buildUserLeads";
import { getLeadGenLogger } from "../../utils/leadGenLogger";
import FullenrichEnrichmentJob from "../../models/FullenrichEnrichmentJob";
import {
  normalizeFullenrichCompanySize,
  resolveFullenrichIndustries,
} from "../../utils/fullenrichEnums";
import { getFullenrichSearchFilters } from "../../utils/fullenrichSearchFilters";
import { FULLENRICH_FUNCTIONS } from "../../utils/fullenrichFilterValues";
import { newFullenrichSearchState } from "../../utils/fullenrichSearchState";
import { organizationPlanInclude, paidPlanOf } from "../../utils/organizationPlan";

const toFilterValues = (values: string[], exactMatch = false) =>
  values.map((value) => ({ value, exact_match: exactMatch, exclude: false }));

const splitFilterValues = (values: unknown[], maxLength = 255): string[] => {
  const result: string[] = [];

  for (const value of values) {
    if (typeof value !== "string") continue;

    const candidates = value
      .split(/[,;\n|]+/)
      .map((candidate) => candidate.trim())
      .filter(Boolean);

    for (const candidate of candidates) {
      const bounded = candidate.slice(0, maxLength).trim();
      if (bounded && !result.includes(bounded)) result.push(bounded);
    }
  }

  return result;
};

export const buildFullenrichSearchPayload = (customerPref: CustomerPref) => {
  const icp = (customerPref.ICP || {}) as Record<string, any>;
  const bp = (customerPref.BP || {}) as Record<string, any>;

  const payload: Record<string, any> = { limit: 100, offset: 0 };
  const filters = getFullenrichSearchFilters(icp, bp);
  let functions = filters.functions;
  let subfunctions = filters.subfunctions;
  if (filters.mode === "hierarchical" && subfunctions.length > 0) {
    if (subfunctions.length === FULLENRICH_FUNCTIONS[functions[0]].length) {
      subfunctions = [];
    } else {
      functions = [];
    }
  }
  if (filters.companyTypes.length) payload.current_company_types = toFilterValues(filters.companyTypes, true);
  if (functions.length) payload.current_position_job_functions = toFilterValues(functions, true);
  if (subfunctions.length) payload.current_position_sub_functions = toFilterValues(subfunctions, true);

  const titles = splitFilterValues([
    bp.role,
    bp.occupation,
    ...(Array.isArray(bp.responsibilities) ? bp.responsibilities : []),
  ]);
  if (titles.length) payload.current_position_titles = toFilterValues(titles);

  const locations = splitFilterValues([
    bp.locations,
    icp.geographical_focus,
  ]);
  if (locations.length) payload.person_locations = toFilterValues(locations);

  const seniorities = splitFilterValues([
    bp.buying_power,
  ]).filter((value) => /owner|founder|c.?level|partner|vp|head|director|senior|manager|entry/i.test(value));
  if (seniorities.length) payload.current_position_seniority_level = toFilterValues(seniorities);

  const industries = resolveFullenrichIndustries(icp.industry);
  if (industries.length) {
    payload.current_company_industries = industries.map((value) => ({
      value,
      exact_match: false,
      exclude: false,
    }));
  }

  const headcounts = normalizeFullenrichCompanySize(icp.company_size);
  if (headcounts.length) {
    payload.current_company_headcounts = headcounts;
  }

  return payload;
};

export const normalizeFullenrichPerson = (person: any) => {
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

export const prepareEnrichmentForLeads = async (
  userId: string,
  organizationId: string,
  leads: any[],
  transaction: Transaction
) => {
  for (const lead of leads) {
    const jobId = crypto.randomUUID();
    const organization = lead.organization && typeof lead.organization === "object"
      ? lead.organization
      : {};
    const payload = {
      name: `Lead generation enrichment ${userId} [job:${jobId}]`,
      data: [{
        ...(lead.first_name ? { first_name: lead.first_name } : {}),
        ...(lead.last_name ? { last_name: lead.last_name } : {}),
        ...(organization.domain ? { domain: organization.domain } : {}),
        ...(organization.name ? { company_name: organization.name } : {}),
        ...(lead.linkedin_url ? { linkedin_url: lead.linkedin_url } : {}),
        enrich_fields: ["contact.work_emails"],
        custom: {
          user_id: String(userId),
          organization_id: String(organizationId),
          lead_id: String(lead.id),
          job_id: jobId,
        },
      }],
    };

    await FullenrichEnrichmentJob.create({
      id: jobId,
      user_id: userId,
      organization_id: organizationId,
      lead_ids: [String(lead.id)],
      enrichment_id: `starting-${crypto.randomUUID()}`,
      name: payload.name,
      status: "NOT_STARTED",
      request_payload: payload,
    }, { transaction });
  }
};

export const fullenrichLeadGen = async (
  userId: string,
  totalLeads: number,
  restart?: boolean,
  expand?: boolean
) => {
  const log = getLeadGenLogger();
  const startedAt = Date.now();
  let generationSnapshot: { icp: unknown; bp: unknown; previousState: unknown } | null = null;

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
      attributes: ["firstName", "lastName", "companyName", "organization_id"],
      include: [organizationPlanInclude],
    });
    const organizationId = user?.organization_id;
    if (!organizationId) throw new Error("Organization not found");

    customerPref.leadsGenerationStatus = LeadsGenerationStatus.ONGOING;
    await customerPref.save();

    if (restart) {
      await Leads.update(
        { status: LeadStatus.VIEWED },
        { where: { owner_id: userId, status: LeadStatus.NEW } }
      );
    }

    const icp: JSON = structuredClone(customerPref.ICP);
    const bp: JSON = structuredClone(customerPref.BP);
    const previousState: FullenrichSearchState | null = customerPref.fullenrichSearchState
      ? structuredClone(customerPref.fullenrichSearchState)
      : null;
    generationSnapshot = { icp, bp, previousState };
    const sameProfile = previousState &&
      isDeepStrictEqual(previousState.icp, icp) &&
      isDeepStrictEqual(previousState.bp, bp);
    const searchState = sameProfile
      ? { ...previousState }
      : newFullenrichSearchState(icp, bp, previousState ? crypto.randomUUID() : null);
    const searchPayload = buildFullenrichSearchPayload(customerPref);

    const existing = await Leads.findAll({
      where: {
        owner_id: userId,
        ...(searchState.cycleId ? {
          [Op.or]: [
            { status: LeadStatus.NEW },
            { fullenrichSearchCycleId: searchState.cycleId },
          ],
        } : {}),
      },
      attributes: ["external_id"],
    });

    const hasSubscription = Boolean(paidPlanOf(user));
    const maxAllowedLeads = hasSubscription ? 20 : 10;
    const currentNewLeadsCount = await Leads.count({
      where: { owner_id: userId, status: LeadStatus.NEW },
    });
    const remainingSlots = Math.max(0, maxAllowedLeads - currentNewLeadsCount);
    const targetCount = Math.min(totalLeads, remainingSlots);
    if (targetCount <= 0) {
      customerPref.leadsGenerationStatus = LeadsGenerationStatus.COMPLETED;
      await customerPref.save();
      return { leads: [], needsExpansion: false, missingCount: 0 };
    }

    const existingIds = new Set(
      existing.map((lead) => lead.external_id).filter((id): id is string => Boolean(id))
    );
    const collectedIds = new Set<string>();
    const people: any[] = [];

    let searchAfter: string | undefined = searchState.cursor ?? undefined;
    const seenCursors = new Set<string>(searchAfter ? [searchAfter] : []);
    const maxSearchPages = 20;

    for (let page = 0; !searchState.exhausted && people.length < targetCount && page < maxSearchPages; page++) {
      const payload = { ...searchPayload };
      if (searchAfter) payload.search_after = searchAfter;
      payload.limit = Math.min(100, targetCount - people.length);

      const response = await fullenrichService.searchPeople(payload);
      if (!Array.isArray(response.data?.people)) {
        throw new Error("FullEnrich returned an invalid people search response");
      }
      const rawPeople = response.data.people;
      if (rawPeople.length > payload.limit) {
        throw new Error("FullEnrich returned more people than requested");
      }

      if (!rawPeople.length) {
        searchState.cursor = null;
        searchState.exhausted = true;
        break;
      }

      for (const rawPerson of rawPeople) {
        const normalized = normalizeFullenrichPerson(rawPerson);
        if (!normalized.id) throw new Error("FullEnrich returned a person without an ID");
        if (existingIds.has(normalized.id) || collectedIds.has(normalized.id)) continue;

        collectedIds.add(normalized.id);
        people.push(normalized);
      }

      const nextCursor = response.data?.metadata?.search_after;
      if (typeof nextCursor !== "string" || !nextCursor) {
        searchState.cursor = null;
        searchState.exhausted = true;
        break;
      }
      if (seenCursors.has(nextCursor)) {
        throw new Error("FullEnrich returned a repeated search cursor");
      }
      seenCursors.add(nextCursor);
      searchAfter = nextCursor;
      searchState.cursor = nextCursor;
    }

    log.info({ provider: "fullenrich", found: people.length, requested: totalLeads }, "Fullenrich lead search completed");

    let scoredLeads: any[] = [];
    if (people.length) {
      const senderProfile = {
        firstName: user?.firstName || null,
        lastName: user?.lastName || null,
        companyName: user?.companyName || null,
      };

      const evaluationResults = await evaluateLeads(customerPref, people, senderProfile);
      scoredLeads = buildUserLeads(userId, people, evaluationResults, customerPref, senderProfile);
      if (scoredLeads.length !== people.length) {
        throw new Error("Lead evaluation did not return every searched person");
      }
    }

    const createdLeads = await database.transaction(async (transaction) => {
      const currentPref = await CustomerPref.findOne({
        where: { userId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!currentPref ||
          !isDeepStrictEqual(currentPref.ICP, icp) ||
          !isDeepStrictEqual(currentPref.BP, bp) ||
          !isDeepStrictEqual(currentPref.fullenrichSearchState ?? null, previousState)) {
        log.info("Lead search results discarded because the profile or search state changed");
        return null;
      }
      const created = await Leads.bulkCreate(
        scoredLeads.map((lead) => ({ ...lead, fullenrichSearchCycleId: searchState.cycleId })),
        { returning: true, transaction }
      );
      await prepareEnrichmentForLeads(userId, organizationId, created, transaction);
      await currentPref.update({
        fullenrichSearchState: searchState,
        leadsGenerationStatus: LeadsGenerationStatus.COMPLETED,
      }, { transaction });
      return created;
    });
    if (!createdLeads) return null;

    if (!people.length) {
      const message = "No lead found, please update buyer persona";
      emitLeadGenerationStatus(userId, { status: "completed", message, foundCount: 0 });
      if (!expand) {
        emitLeadExpansionPrompt(userId, { missingCount: totalLeads, foundCount: 0, totalLeads });
      }
      return { leads: [], message, needsExpansion: !expand, missingCount: totalLeads };
    }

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
    const providerMessage =
      typeof error?.message === "string" && !/authorization|bearer|api.?key/i.test(error.message)
        ? error.message
        : "Fullenrich lead generation failed";

    if (generationSnapshot) {
      const snapshot = generationSnapshot;
      const current = await database.transaction(async (transaction) => {
        const pref = await CustomerPref.findOne({
          where: { userId },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!pref ||
            !isDeepStrictEqual(pref.ICP, snapshot.icp) ||
            !isDeepStrictEqual(pref.BP, snapshot.bp) ||
            !isDeepStrictEqual(pref.fullenrichSearchState ?? null, snapshot.previousState)) {
          return false;
        }
        await pref.update({ leadsGenerationStatus: LeadsGenerationStatus.FAILED }, { transaction });
        return true;
      });
      if (!current) {
        log.error({ provider: "fullenrich", message: providerMessage }, "Stale FullEnrich lead search failed");
        return null;
      }
    } else {
      await CustomerPref.update(
        { leadsGenerationStatus: LeadsGenerationStatus.FAILED },
        { where: { userId } }
      );
    }

    logger.error(
      {
        provider: "fullenrich",
        status: error?.status ?? null,
        code: error?.code ?? null,
        message: providerMessage,
        userId,
      },
      "Fullenrich lead generation failed"
    );

    emitLeadGenerationStatus(userId, {
      status: "failed",
      message: providerMessage,
    });
    return null;
  }
};
