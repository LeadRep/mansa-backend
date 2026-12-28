import { NextFunction, Request, Response } from "express";
import Organizations from "../models/Organizations";
import Users from "../models/Users";
import sendResponse from "../utils/http/sendResponse";
import logger from "../logger";

/** Rejects the request unless institutional leads are on for the user's organization. Use after userAuth. */
export const requireImModule = async (
  request: Request,
  response: Response,
  next: NextFunction
) => {
  try {
    // The app shows this page to everyone in the test environment.
    if (process.env.APP_ENV === "test") return next();

    const user = await Users.findByPk(request.user?.id, { attributes: ["organization_id"] });
    const organization = user?.organization_id
      ? await Organizations.findByPk(user.organization_id, { attributes: ["imModule"] })
      : null;
    if (!organization?.imModule) {
      sendResponse(response, 403, "Institutional leads are not enabled for your organization");
      return;
    }
    next();
  } catch (error) {
    logger.error(error, "Error checking institutional leads access");
    sendResponse(response, 500, "Internal server error");
  }
};
