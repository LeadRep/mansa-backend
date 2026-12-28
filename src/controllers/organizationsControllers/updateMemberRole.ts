import { Request, Response } from "express";
import logger from "../../logger";
import Users from "../../models/Users";
import sendResponse from "../../utils/http/sendResponse";
import { transferOwnership } from "../../utils/organizationMembership";

/** Lets an admin make another member an admin, or a member again. The owner can also pass on ownership. */
export const updateMemberRole = async (request: Request, response: Response) => {
  try {
    const callerId = request.user?.id;
    const { organization_id, user_id } = request.params;
    const { role } = request.body;

    if (!["owner", "admin", "member"].includes(role)) {
      return sendResponse(response, 400, "Role must be owner, admin or member");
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

    if (role === "owner") {
      if (request.organization?.role !== "owner") {
        return sendResponse(response, 403, "Only the owner can choose a new owner");
      }
      if (!(await transferOwnership(organization_id, callerId!, user_id))) {
        return sendResponse(response, 404, "Member not found");
      }
      return sendResponse(response, 200, "Ownership transferred", { id: user_id, orgRole: role });
    }

    await member.update({ orgRole: role });
    return sendResponse(response, 200, "Role updated", { id: member.id, orgRole: role });
  } catch (error: any) {
    logger.error(error, "Update member role error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};
