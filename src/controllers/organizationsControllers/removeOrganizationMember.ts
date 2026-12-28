import { Request, Response } from "express";
import logger from "../../logger";
import sendResponse from "../../utils/http/sendResponse";
import { RemovalError, removeMember } from "../../utils/organizationMembership";

const REFUSALS: Record<RemovalError, [number, string]> = {
  not_found: [404, "Member not found"],
  owner: [403, "The owner can't be removed"],
  recipient: [400, "Choose another member to take over the leads and deals"],
};

/** Removes a member. `handoverTo` receives their leads and deals, by default the caller. */
export const removeOrganizationMember = async (request: Request, response: Response) => {
  try {
    const callerId = request.user?.id;
    const { organization_id, user_id } = request.params;
    const handoverTo = request.query.handoverTo ?? callerId;
    if (user_id === callerId) {
      return sendResponse(response, 400, "You can't remove yourself");
    }
    if (typeof handoverTo !== "string") {
      return sendResponse(response, ...REFUSALS.recipient);
    }
    const refused = await removeMember(organization_id, user_id, handoverTo);
    if (refused) return sendResponse(response, ...REFUSALS[refused]);
    logger.info({ organization_id, user_id, handoverTo, callerId }, "Member removed from organization");
    return sendResponse(response, 200, "Member removed");
  } catch (error: any) {
    logger.error(error, "Remove member error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};
