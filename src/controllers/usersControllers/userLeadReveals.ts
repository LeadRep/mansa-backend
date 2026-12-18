import { Request, Response } from "express";
import UserLeadReveal from "../../models/UserLeadReveal";
import logger from "../../logger";
import sendResponse from "../../utils/http/sendResponse";

export const getUserLeadReveals = async (request: Request, response: Response) => {
  const userId = request.user?.id;
  if (!userId) return sendResponse(response, 401, "Unauthorized");

  try {
    const reveals = await UserLeadReveal.findAll({
      attributes: ["lead_id"],
      where: { user_id: userId },
      order: [["revealed_at", "DESC"]],
    });

    return sendResponse(
      response,
      200,
      "Revealed leads fetched",
      reveals.map((reveal) => reveal.lead_id)
    );
  } catch (error) {
    logger.error({ err: error, userId }, "Failed to fetch revealed leads");
    return sendResponse(response, 500, "Failed to fetch revealed leads");
  }
};
