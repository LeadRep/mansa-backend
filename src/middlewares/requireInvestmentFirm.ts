import { NextFunction, Request, Response } from "express";
import Organizations from "../models/Organizations";
import Users from "../models/Users";
import sendResponse from "../utils/http/sendResponse";
import logger from "../logger";

/** Rejects the request unless the investment firms page is on for the user's organization. Use after userAuth. */
export const requireInvestmentFirm = async (
  request: Request,
  response: Response,
  next: NextFunction
) => {
  try {
    const user = await Users.findByPk(request.user?.id, { attributes: ["organization_id"] });
    const organization = user?.organization_id
      ? await Organizations.findByPk(user.organization_id, { attributes: ["investmentFirm"] })
      : null;
    if (!organization?.investmentFirm) {
      sendResponse(response, 403, "Investment firms are not enabled for your organization");
      return;
    }
    next();
  } catch (error) {
    logger.error(error, "Error checking investment firms access");
    sendResponse(response, 500, "Internal server error");
  }
};
