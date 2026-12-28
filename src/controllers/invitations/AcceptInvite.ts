import { Request, Response } from "express";
import { Transaction } from "sequelize";
import { v4 } from "uuid";
import { database } from "../../configs/database/database";
import logger from "../../logger";
import { CustomerPref } from "../../models/CustomerPref";
import Invitations from "../../models/Invitations";
import Users, { userRole } from "../../models/Users";
import sendResponse from "../../utils/http/sendResponse";
import { findOpenInvitation } from "../../utils/invitations";
import { canJoinByInvitation } from "../../utils/organizationMembership";
import { hashPassword } from "../../utils/services/password";
import { subscriptionNameToRefreshLeads } from "../../utils/services/subscriptionNameToRefreshLeads";
import { runLeadGeneration } from "../leadsController/leadGenSelector";
import { createDeal } from "../usersControllers/deals/createDeal";

/** Only one of two simultaneous requests gets past this, and none after a cancellation. */
const claim = async (invitation: any, transaction: Transaction) => {
  const [claimed] = await Invitations.update(
    { status: "accepted" },
    { where: { invitation_id: invitation.invitation_id, token: invitation.token, status: "pending" }, transaction }
  );
  return claimed === 1;
};

const isEmpty = (profile: unknown) => Object.keys(profile ?? {}).length === 0;

export const AcceptInvite = async (request: Request, response: Response) => {
  try {
    const { token, password, firstName, lastName } = request.body;
    const invitation = await findOpenInvitation(token);
    if (!invitation) {
      return sendResponse(response, 404, "Invalid or expired invitation");
    }

    const inviter = await Users.findOne({ where: { id: invitation.inviter_id } });
    const inviterCanInvite =
      inviter?.role === userRole.ADMIN ||
      (inviter?.organization_id === invitation.organization_id && ["owner", "admin"].includes(inviter?.orgRole));
    if (!inviterCanInvite) {
      return sendResponse(response, 403, "The invitation is not valid anymore. Please contact your organization admin.");
    }

    const organization = invitation.organization;
    const membership = {
      organization_id: invitation.organization_id,
      orgRole: invitation.role || "member",
      companyName: organization?.name,
      subscriptionName: organization?.plan || "free",
      subscriptionStartDate: organization?.subscriptionStartDate || null,
      subscriptionEndDate: organization?.subscriptionEndDate || null,
    };
    // The plan may have been upgraded since the invitation was sent.
    const allowance = Math.max(
      invitation.initial_allowance ?? 0,
      subscriptionNameToRefreshLeads[organization?.plan || "free"] ?? 100
    );

    const account = await Users.findOne({ where: { email: invitation.email } });
    if (account) {
      if (account.organization_id === invitation.organization_id) {
        return sendResponse(response, 409, "User already exists");
      }
      const joined = await database.transaction(async (transaction) => {
        if (!(await canJoinByInvitation(account, transaction)) || !(await claim(invitation, transaction))) return false;
        await account.update(membership, { transaction });
        const pref = await CustomerPref.findOne({ where: { userId: account.id }, transaction });
        // Their own targeting stays, if they have any.
        const targeting = isEmpty(pref?.ICP) && isEmpty(pref?.BP) ? organization?.defaultTargeting : null;
        await pref?.update({ refreshLeads: Math.max(pref.refreshLeads ?? 0, allowance), ...targeting }, { transaction });
        return true;
      });
      if (!joined) {
        return sendResponse(response, 409, "This account can't join another organization");
      }
      return sendResponse(response, 200, "Invitation accepted.");
    }

    if (!firstName || !lastName) {
      return sendResponse(response, 400, "firstName and lastName are required");
    }
    if (typeof password !== "string" || password.length < 4) {
      return sendResponse(response, 400, "Password must be at least 4 characters long");
    }
    const hashedPassword = await hashPassword(password);

    // A new member starts with the targeting of the invitation, or else of the colleague who
    // invited them. LeadRep admins invite from outside: then it is the organization's own.
    const inviterPref = await CustomerPref.findOne({ where: { userId: invitation.inviter_id } });
    const fromColleague = inviter?.organization_id === invitation.organization_id;
    const targeting = fromColleague ? inviterPref : organization?.defaultTargeting;
    const ICP = invitation.ICP ?? targeting?.ICP ?? {};
    const BP = invitation.BP ?? targeting?.BP ?? {};
    const preferredLanguage = (inviterPref?.appSettings as any)?.preferredLanguage;

    const user = await database.transaction(async (transaction) => {
      if (!(await claim(invitation, transaction))) return null;
      const created = await Users.create(
        {
          ...membership,
          id: v4(),
          userName: request.body.userName || null,
          phone: request.body.phone,
          picture: request.body.picture || null,
          website: organization?.website || null,
          address: organization?.address || null,
          country: organization?.country || null,
          city: organization?.city || null,
          role: userRole.USER,
          isBlocked: null,
          email: invitation.email.toLowerCase(),
          firstName,
          lastName,
          password: hashedPassword,
          isVerified: true,
        },
        { transaction }
      );
      await CustomerPref.create(
        {
          id: v4(),
          userId: created.id,
          ICP,
          BP,
          territories: invitation.territories ?? (fromColleague ? inviterPref?.territories : null) ?? [],
          refreshLeads: allowance,
          // Only the language: the inviter's settings also hold their connected accounts.
          appSettings: invitation.app_settings ?? (preferredLanguage ? { preferredLanguage } : null),
        },
        { transaction }
      );
      return created;
    });
    if (!user) {
      return sendResponse(response, 404, "Invalid or expired invitation");
    }
    await createDeal(user.id);

    // Without any targeting the search would spend credits on random people.
    if (!isEmpty(ICP) || !isEmpty(BP)) {
      runLeadGeneration(user.id, 10, false, false, "invitation_accepted").catch((error: unknown) => {
        logger.error({ err: error, userId: user.id }, "Invitation lead generation failed");
      });
    }

    const rawUser = typeof (user as any).toJSON === "function" ? (user as any).toJSON() : user;
    const { password: _password, ...sanitizedUser } = rawUser;
    return sendResponse(response, 200, "Invitation accepted. Account created.", { user: sanitizedUser });
  } catch (error: any) {
    logger.error(error, "Accept Invite Error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};
