import { Request, Response } from "express";
import logger from "../../logger";
import Invitations from "../../models/Invitations";
import sendResponse from "../../utils/http/sendResponse";

/** Invitations nobody has accepted yet, including expired ones so they can be sent again. */
export const listInvitations = async (request: Request, response: Response) => {
  try {
    const invitations = await Invitations.findAll({
      where: { organization_id: request.params.organization_id, status: "pending" },
      // Never the token: it lets its holder join.
      attributes: ["invitation_id", "email", "role", "expiryAt"],
      order: [["updatedAt", "DESC"]],
    });
    return sendResponse(response, 200, "Invitations retrieved", { invitations });
  } catch (error: any) {
    logger.error(error, "List invitations error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};

export const cancelInvitation = async (request: Request, response: Response) => {
  try {
    const { organization_id, invitation_id } = request.params;
    const [cancelled] = await Invitations.update(
      { status: "cancelled" },
      { where: { invitation_id, organization_id, status: "pending" } }
    );
    if (!cancelled) return sendResponse(response, 404, "Invitation not found");
    return sendResponse(response, 200, "Invitation cancelled");
  } catch (error: any) {
    logger.error(error, "Cancel invitation error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};
