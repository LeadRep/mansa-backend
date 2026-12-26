import { Request, Response } from "express";
import logger from "../../logger";
import Users from "../../models/Users";
import sendResponse from "../../utils/http/sendResponse";

/** Lets an organization admin make another member an admin, or a member again. */
export const updateMemberRole = async (request: Request, response: Response) => {
  try {
    const callerId = request.user?.id;
    const { organization_id, user_id } = request.params;
    const { role } = request.body;

    if (!["admin", "member"].includes(role)) {
      return sendResponse(response, 400, "Role must be admin or member");
    }

    const caller = await Users.findOne({
      where: { id: callerId, organization_id, orgRole: ["owner", "admin"] },
    });
    if (!caller) {
      return sendResponse(response, 403, "Only organization admins can change roles");
    }
    // The caller stays an admin, so an organization is never left without one.
    if (user_id === callerId) {
      return sendResponse(response, 400, "You can't change your own role");
    }

    const member = await Users.findOne({ where: { id: user_id, organization_id } });
    if (!member) return sendResponse(response, 404, "Member not found");
    if (member.orgRole === "owner") {
      return sendResponse(response, 403, "The owner's role can't be changed");
    }

    await member.update({ orgRole: role });
    return sendResponse(response, 200, "Role updated", { id: member.id, orgRole: role });
  } catch (error: any) {
    logger.error(error, "Update member role error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};
