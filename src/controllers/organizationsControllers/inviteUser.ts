import { Request, Response } from "express";
import Users from "../../models/Users";
import sendResponse from "../../utils/http/sendResponse";
import logger from "../../logger";
import Invitations from "../../models/Invitations";
import { Op, WhereOptions } from "sequelize";
import { v4 } from "uuid";
import crypto from "crypto";

import Organizations from "../../models/Organizations";
import { sendEmail } from "../../configs/email/emailConfig";
import {CustomerPref} from "../../models/CustomerPref";
import { INVITATION_DAYS, invitationExpiry } from "../../utils/invitations";
import { canJoinByInvitation } from "../../utils/organizationMembership";

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

export async function sendInviteEmail(orgName: string, to: string, inviteLink: string, language: string = 'en') {
  logger.info({ to, language }, "Sending invite email");

  const supportEmail = process.env.SUPPORT_EMAIL || "info@leadrep.ai";
  const expiresDays = String(INVITATION_DAYS);

  const safeOrgName = escapeHtml(orgName);
  const safeInviteLink = escapeHtml(encodeURI(inviteLink));
  const safeSupportEmail = escapeHtml(supportEmail);

  const html = language === 'fr' ? `
    <p>Bonjour,</p>
    <p>Vous avez été invité(e) à rejoindre l'espace de travail de <strong>${safeOrgName}</strong>.</p>
    <p>Pour accepter l'invitation et commencer, cliquez sur le bouton ci-dessous :</p>
    <p style="text-align:center;">
      <a href="${safeInviteLink}" style="display:inline-block;padding:12px 20px;background:#1a73e8;color:#ffffff;text-decoration:none;border-radius:6px;">
        Accepter l'invitation
      </a>
    </p>
    <p>Si le bouton ci-dessus ne fonctionne pas, copiez et collez ce lien dans votre navigateur :</p>
    <p><a href="${safeInviteLink}">${safeInviteLink}</a></p>
    <p style="color:#666;font-size:13px;">
      Ce lien expire dans ${expiresDays} jours et ne peut être utilisé qu'une seule fois. Si vous n'attendiez pas cette invitation, ignorez cet email ou contactez <a href="mailto:${safeSupportEmail}">${safeSupportEmail}</a>.
    </p>
    <br>
    <p>Cordialement</p>
    <hr style="border:none;border-top:1px solid #eee;margin-top:16px;">
    <p style="color:#999;font-size:12px;">Vous recevez cet email car une invitation a été envoyée pour l'espace de travail ${safeOrgName}. Si vous pensez qu'il s'agit d'une erreur, contactez <a href="mailto:${safeSupportEmail}">${safeSupportEmail}</a>.</p>
  ` : `
    <p>Hello,</p>
    <p>You have been invited to join <strong>${safeOrgName}</strong>'s workspace.</p>
    <p>To accept the invitation and get started, click the button below:</p>
    <p style="text-align:center;">
      <a href="${safeInviteLink}" style="display:inline-block;padding:12px 20px;background:#1a73e8;color:#ffffff;text-decoration:none;border-radius:6px;">
        Accept Invitation
      </a>
    </p>
    <p>If the button above does not work, copy and paste this link into your browser:</p>
    <p><a href="${safeInviteLink}">${safeInviteLink}</a></p>
    <p style="color:#666;font-size:13px;">
      This link expires in ${expiresDays} days and can only be used once. If you did not expect this invitation, ignore this email or contact <a href="mailto:${safeSupportEmail}">${safeSupportEmail}</a>.
    </p>
    <br>
    <p>Best regards</p>
    <hr style="border:none;border-top:1px solid #eee;margin-top:16px;">
    <p style="color:#999;font-size:12px;">You are receiving this email because an invitation was sent to ${safeOrgName} workspace. If you believe this is an error, contact <a href="mailto:${safeSupportEmail}">${safeSupportEmail}</a>.</p>
  `;

  const text = language === 'fr' ? [
    `Bonjour,`,
    ``,
    `Vous avez été invité(e) à rejoindre l'espace de travail de ${orgName}.`,
    ``,
    `Accepter l'invitation: ${inviteLink}`,
    ``,
    `Si le lien ci-dessus ne fonctionne pas, copiez et collez-le dans votre navigateur.`,
    ``,
    `Note: Ce lien expire dans ${expiresDays} jours et ne peut être utilisé qu'une seule fois.`,
    `Si vous n'attendiez pas cette invitation, ignorez cet email ou contactez ${supportEmail}.`,
    ``,
    `Cordialement,`
  ].join('\n') : [
    `Hello,`,
    ``,
    `You have been invited to join ${orgName}'s workspace.`,
    ``,
    `Accept invitation: ${inviteLink}`,
    ``,
    `If the link above does not work, copy and paste it into your browser.`,
    ``,
    `Note: This link expires in ${expiresDays} days and can only be used once.`,
    `If you did not expect this invitation, ignore this email or contact ${supportEmail}.`,
    ``,
    `Best regards,`
  ].join('\n');

  const subject = language === 'fr' ?
    "Vous êtes invité(e) à rejoindre l'organisation" :
    "You're invited to join the organization";

  await sendEmail(
    to,
    subject,
    text,
    html
  );
}

export type InvitationRefusal = "member" | "has_account" | "too_soon" | "daily_limit";

const RESEND_AFTER_MS = 60 * 1000;
const DAILY_LIMIT = 50;

/** Creates the invitation, or renews the earlier one for this email, and sends the link. */
export const sendInvitation = async ({ organization, email, firstName, lastName, role = "member", inviterId, language, limited = true, onCreate }: {
  organization: any;
  email: string;
  firstName?: string;
  lastName?: string;
  role?: string;
  inviterId: string;
  language?: string;
  /** Workspace admins can only send so many, so the form can't be used for spam. */
  limited?: boolean;
  /** Saved with a new invitation and kept when it is sent again. */
  onCreate?: { initial_allowance?: number; app_settings?: JSON };
}): Promise<InvitationRefusal | null> => {
  const { organization_id } = organization;
  const account = await Users.findOne({ where: { email } });
  if (account?.organization_id === organization_id) return "member";
  if (account && !(await canJoinByInvitation(account))) return "has_account";

  // One row per person and organization, whatever happened to the earlier invitation.
  const earlier = await Invitations.findOne({ where: { organization_id, email } });
  if (limited) {
    if (earlier?.status === "pending" && Date.now() - new Date(earlier.updatedAt).getTime() < RESEND_AFTER_MS) return "too_soon";
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const sentToday = await Invitations.count({ where: { organization_id, updatedAt: { [Op.gt]: since } } as WhereOptions });
    if (sentToday >= DAILY_LIMIT) return "daily_limit";
  }

  const token = crypto.randomBytes(32).toString("hex");
  const values = { role, inviter_id: inviterId, token, status: "pending" as const, expiryAt: invitationExpiry() };
  if (earlier) {
    await earlier.update({ ...values, ...(firstName ? { firstName } : {}), ...(lastName ? { lastName } : {}) });
  } else {
    await Invitations.create({ ...onCreate, ...values, invitation_id: v4(), organization_id, email, firstName, lastName });
  }
  await sendInviteEmail(organization.name, email, `${process.env.APP_DOMAIN}/accept-invite?token=${token}`, language);
  return null;
};

export const INVITATION_REFUSALS: Record<InvitationRefusal, [number, string]> = {
  member: [409, "User is already a member"],
  has_account: [409, "This person already has an account that can't be moved to your organization"],
  too_soon: [429, "Wait a minute before sending this invitation again"],
  daily_limit: [429, "Your organization has reached its daily limit of invitations"],
};

export const inviteUser = async (request: Request, response: Response) => {
  try {
    const userId = request.user!.id;
    const { organization_id } = request.params;
    const { firstName, lastName, role } = request.body;
    const email = typeof request.body.email === "string" ? request.body.email.trim().toLowerCase() : "";

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return sendResponse(response, 400, "A valid email is required");
    }
    if (role !== undefined && !["admin", "member"].includes(role)) {
      return sendResponse(response, 400, "Role must be admin or member");
    }
    const organization = await Organizations.findOne({ where: { organization_id } });
    if (!organization) {
      return sendResponse(response, 400, "Organization not found");
    }

    const inviterPref = await CustomerPref.findOne({ where: { userId } });
    const language = (inviterPref?.appSettings as any)?.preferredLanguage || "en";
    const refused = await sendInvitation({ organization, email, firstName, lastName, role, inviterId: userId, language });
    if (refused) {
      return sendResponse(response, ...INVITATION_REFUSALS[refused], { reason: refused });
    }
    return sendResponse(response, 200, "Invitation sent successfully");
  } catch (error: any) {
    logger.error(error, "Invite User Error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};
