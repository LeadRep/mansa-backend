import { Op } from "sequelize";
import FullenrichEnrichmentJob from "../models/FullenrichEnrichmentJob";
import UserLeadReveal from "../models/UserLeadReveal";
import { isFullenrichEnabledForUser } from "./fullenrichModule";

type LeadRecord = {
  toJSON: () => object;
};

export const getRevealedLeadIdSet = async (
  userId: string,
  leadIds: string[]
): Promise<Set<string>> => {
  if (leadIds.length === 0) return new Set();

  const reveals = await UserLeadReveal.findAll({
    attributes: ["lead_id"],
    where: {
      user_id: userId,
      lead_id: { [Op.in]: [...new Set(leadIds)] },
    },
  });

  return new Set(reveals.map((reveal) => reveal.lead_id));
};

export const serializeLeadContactInfo = (
  lead: LeadRecord,
  revealedLeadIds: Set<string>
): Record<string, unknown> => {
  const serializedLead = lead.toJSON() as Record<string, unknown>;
  if (
    typeof serializedLead.id === "string" &&
    revealedLeadIds.has(serializedLead.id)
  ) {
    return serializedLead;
  }

  return {
    ...serializedLead,
    email: null,
    phone: null,
  };
};

export const serializeLeadContactsForUser = async (
  userId: string,
  leads: LeadRecord[]
): Promise<Record<string, unknown>[]> => {
  if (leads.length === 0) return [];

  const serializedLeads = leads.map((lead) => ({
    lead,
    data: lead.toJSON() as Record<string, unknown>,
  }));
  const leadIds = serializedLeads
    .map(({ data }) => data.id)
    .filter((id): id is string => typeof id === "string");
  const fullenrichEnabled = await isFullenrichEnabledForUser(userId);
  const protectedLeadIds = fullenrichEnabled
    ? new Set(leadIds)
    : new Set(
        (await FullenrichEnrichmentJob.findAll({
          attributes: ["lead_ids"],
          where: {
            user_id: userId,
            lead_ids: { [Op.overlap]: leadIds },
          },
        })).flatMap((job) => job.lead_ids || [])
      );
  const revealedLeadIds = await getRevealedLeadIdSet(
    userId,
    leadIds.filter((leadId) => protectedLeadIds.has(leadId))
  );

  return serializedLeads.map(({ lead, data }) =>
    typeof data.id !== "string" || protectedLeadIds.has(data.id)
      ? serializeLeadContactInfo(lead, revealedLeadIds)
      : data
  );
};
