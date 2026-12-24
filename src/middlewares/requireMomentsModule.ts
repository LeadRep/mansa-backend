import { NextFunction, Request, Response } from "express";
import Organizations from "../models/Organizations";
import Users from "../models/Users";
import sendResponse from "../utils/http/sendResponse";
import logger from "../logger";

/** Rejects the request unless Moments is on for the user's organization. Use after userAuth. */
export const requireMomentsModule = async (
  request: Request,
  response: Response,
  next: NextFunction
) => {
  try {
    const user = await Users.findByPk(request.user?.id, { attributes: ["organization_id"] });
    const organization = user?.organization_id
      ? await Organizations.findByPk(user.organization_id, { attributes: ["momentsModule"] })
      : null;
    if (!organization?.momentsModule) {
      sendResponse(response, 403, "Moments is not enabled for your organization");
      return;
    }
    next();
  } catch (error) {
    logger.error(error, "Error checking Moments access");
    sendResponse(response, 500, "Internal server error");
  }
};
