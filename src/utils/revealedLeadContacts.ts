import { Op } from "sequelize";
import UserLeadReveal from "../models/UserLeadReveal";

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
