import { Request, Response } from "express";
import sendResponse from "../../utils/http/sendResponse";
import logger from "../../logger";
import Users from "../../models/Users";
import { INVITATION_REFUSALS, sendInvitation } from "../organizationsControllers/inviteUser";
import Organizations from "../../models/Organizations";

export const adminInviteUser = async (request: Request, response: Response) => {
  try {
    const adminUserId = request.user?.id;
    const { email, firstName, lastName, role, organization_id, language} = request.body;
    const normalizeEmail = email?.trim().toLowerCase();

    logger.info(
      {
        organization_id,
        email: normalizeEmail,
        role,
        adminUserId
      },
      "adminInviteUser request received"
    );

    // Validate required fields
    if (!organization_id || !email || !firstName || !lastName || !role) {
      return sendResponse(response, 400, "Organization ID, email, firstName, lastName, and role are required");
    }

    // Validate role
    if (!['member', 'admin'].includes(role)) {
      return sendResponse(response, 400, "Role must be either 'member' or 'admin'");
    }

    // Check if the requesting user is an admin (assuming you have admin role check)
    const adminUser = await Users.findOne({
      where: { id: adminUserId }
    });

    if (!adminUser || adminUser.role !== 'admin') {
      return sendResponse(response, 403, "Only system admins can invite users to organizations");
    }

    // Check if organization exists
    const organization = await Organizations.findOne({
      where: { organization_id: organization_id }
    });

    if (!organization) {
      return sendResponse(response, 404, "Organization not found");
    }

    const refused = await sendInvitation({
      organization,
      email: normalizeEmail,
      firstName,
      lastName,
      role,
      inviterId: adminUserId!,
      language,
      limited: false,
    });
    if (refused) {
      return sendResponse(response, ...INVITATION_REFUSALS[refused]);
    }

    logger.info(`Invitation email sent to ${normalizeEmail} for organization ${organization.name}`);
    return sendResponse(response, 200, "Invitation sent successfully");

  } catch (error: any) {
    logger.error(error, "Admin Invite User Error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};