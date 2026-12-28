import { Request, Response } from "express";
import logger from "../../logger";
import Users from "../../models/Users";
import sendResponse from "../../utils/http/sendResponse";
import { findOpenInvitation } from "../../utils/invitations";

export const ValidateInvite = async (request: Request, response: Response) => {
  try {
    const invitation = await findOpenInvitation(request.query.token);
    if (!invitation) {
      return sendResponse(response, 404, "Invalid or expired invitation");
    }
    const account = await Users.findOne({ where: { email: invitation.email }, attributes: ["id"] });
    return sendResponse(response, 200, "Invitation valid.", {
      invitationPayload: {
        email: invitation.email,
        firstName: invitation.firstName ?? null,
        lastName: invitation.lastName ?? null,
        role: invitation.role ?? null,
        organization: { name: invitation.organization?.name ?? null },
        // They join with the account they have, so the page asks for no password.
        hasAccount: Boolean(account),
      },
    });
  } catch (error: any) {
    logger.error(error, "validate Invite Error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};
