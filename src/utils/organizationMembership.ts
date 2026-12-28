import { literal, QueryTypes, Transaction } from "sequelize";
import { v4 } from "uuid";
import { database } from "../configs/database/database";
import { CustomerPref } from "../models/CustomerPref";
import { DealContact } from "../models/DealContacts";
import { DealContactNote } from "../models/DealContactNotes";
import Deals from "../models/Deals";
import FullenrichEnrichmentJob from "../models/FullenrichEnrichmentJob";
import Invitations from "../models/Invitations";
import { Leads } from "../models/Leads";
import Organizations from "../models/Organizations";
import Payment from "../models/Payments";
import SharedLeads from "../models/SharedLeads";
import Users from "../models/Users";
import { applyStageProbabilities } from "./deals/stageProbabilities";
import { isPaidPlan } from "./organizationPlan";

/**
 * Whether someone who already has an account can move to another organization by invitation.
 * Their email must be confirmed: otherwise anyone could register a colleague's address first
 * and get in when the colleague accepts. They also can't leave teammates or a paid plan behind.
 */
export const canJoinByInvitation = async (user: any, transaction?: Transaction): Promise<boolean> => {
  if (!user.isVerified) return false;
  const [organization, members] = await Promise.all([
    Organizations.findByPk(user.organization_id, { attributes: ["plan"], transaction }),
    Users.count({ where: { organization_id: user.organization_id }, transaction }),
  ]);
  return members === 1 && !isPaidPlan(organization?.plan);
};

const nameOf = (stage: any) => String(stage?.name ?? "").trim().toLowerCase();

/** Adds the stages that only `source` has, each after the stage it followed there. */
export const mergeStages = (target: any[], source: any[]) => {
  const stages = [...target];
  const targetIdBySourceId = new Map<string, string>();
  let position = -1;
  for (const stage of source) {
    const match = stages.findIndex((other) => nameOf(other) === nameOf(stage));
    if (match >= 0) {
      position = match;
    } else {
      position += 1;
      stages.splice(position, 0, { ...stage, id: v4() });
    }
    targetIdBySourceId.set(stage.id, stages[position].id);
  }
  return {
    stages: stages.length === target.length ? target : applyStageProbabilities(stages),
    targetIdBySourceId,
  };
};

const handOverDeals = async (from: string, to: string, transaction: Transaction) => {
  const [target] = await Deals.findOrCreate({
    where: { userId: to },
    defaults: { id: v4(), userId: to, stages: [] },
    transaction,
  });
  for (const source of await Deals.findAll({ where: { userId: from }, transaction })) {
    const { stages, targetIdBySourceId } = mergeStages(target.stages || [], source.stages || []);
    if (stages !== target.stages) await target.update({ stages }, { transaction });
    for (const [sourceId, targetId] of targetIdBySourceId) {
      // The moved contacts go below the ones that are already in the stage.
      const existing = await DealContact.count({ where: { deal_id: target.id, stage_id: targetId }, transaction });
      await DealContact.update(
        { deal_id: target.id, stage_id: targetId, owner_id: to, order_index: literal(`order_index + ${Number(existing)}`) as any },
        { where: { deal_id: source.id, stage_id: sourceId, owner_id: from }, transaction }
      );
    }
  }
  // Contacts whose stage no longer exists were invisible. Show them in the first stage.
  if (target.stages?.length) {
    await DealContact.update(
      { deal_id: target.id, stage_id: target.stages[0].id, owner_id: to },
      { where: { owner_id: from }, transaction }
    );
  }
  await DealContactNote.update({ owner_id: to }, { where: { owner_id: from }, transaction });
};

const handOverLeads = async (from: string, to: string, organizationId: string, transaction: Transaction) => {
  await Leads.update({ owner_id: to }, { where: { owner_id: from }, transaction });
  // Jobs and reveals decide which contact details are visible, also behind shared links.
  // They must follow the leads, or details that nobody revealed would show.
  await FullenrichEnrichmentJob.update(
    { user_id: to, organization_id: organizationId },
    { where: { user_id: from }, transaction }
  );
  await database.query(
    `UPDATE "UserLeadReveals" AS moved SET user_id = :to
     WHERE user_id = :from AND NOT EXISTS (
       SELECT 1 FROM "UserLeadReveals" AS own WHERE own.user_id = :to AND own.lead_id = moved.lead_id
     )`,
    { replacements: { from, to }, type: QueryTypes.UPDATE, transaction }
  );
  await SharedLeads.update({ userId: to }, { where: { userId: from }, transaction });
};

export type RemovalError = "not_found" | "owner" | "recipient";

/**
 * Takes a member out of the organization. Their leads, deals and payment records go to
 * another member. They keep their account, mailboxes and chats, in a free organization of
 * their own. Returns why it was refused, or null when done.
 */
export const removeMember = (organizationId: string, memberId: string, recipientId: string) =>
  database.transaction(async (transaction): Promise<RemovalError | null> => {
    // One membership change at a time, so nobody hands over to someone who is being removed.
    await Organizations.findByPk(organizationId, { transaction, lock: transaction.LOCK.UPDATE });
    const inOrganization = (id: string) =>
      Users.findOne({ where: { id, organization_id: organizationId }, transaction });
    const member = await inOrganization(memberId);
    if (!member) return "not_found";
    if (member.orgRole === "owner") return "owner";
    if (recipientId === memberId || !(await inOrganization(recipientId))) return "recipient";

    await handOverLeads(memberId, recipientId, organizationId, transaction);
    await handOverDeals(memberId, recipientId, transaction);
    // The monthly refresh finds the subscription through the payments of current members.
    await Payment.update({ user_id: recipientId }, { where: { user_id: memberId, status: "paid" }, transaction });
    await Invitations.update(
      { inviter_id: recipientId },
      { where: { inviter_id: memberId, organization_id: organizationId, status: "pending" }, transaction }
    );

    const name = `${member.firstName} ${member.lastName}`.trim() || member.email;
    const own = await Organizations.create({ organization_id: v4(), name, plan: "free" }, { transaction });
    await member.update(
      {
        organization_id: own.organization_id,
        orgRole: "owner",
        companyName: name,
        subscriptionName: null,
        subscriptionStartDate: null,
        subscriptionEndDate: null,
      } as any,
      { transaction }
    );
    // What is left of the allowance was paid for by the organization.
    await CustomerPref.update({ refreshLeads: 0 }, { where: { userId: memberId }, transaction });
    return null;
  });

/** Makes another member the owner. The current owner becomes an admin. */
export const transferOwnership = (organizationId: string, ownerId: string, memberId: string) =>
  database.transaction(async (transaction): Promise<boolean> => {
    await Organizations.findByPk(organizationId, { transaction, lock: transaction.LOCK.UPDATE });
    const [promoted] = await Users.update(
      { orgRole: "owner" },
      { where: { id: memberId, organization_id: organizationId }, transaction }
    );
    if (!promoted) return false;
    const [demoted] = await Users.update(
      { orgRole: "admin" },
      { where: { id: ownerId, organization_id: organizationId, orgRole: "owner" }, transaction }
    );
    if (!demoted) throw new Error("The caller is no longer the owner");
    return true;
  });
