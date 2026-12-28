import { Response } from "express";
import { JwtPayload } from "jsonwebtoken";
import sendResponse from "../../utils/http/sendResponse";
import { CustomerPref } from "../../models/CustomerPref";
import logger from "../../logger";
import Users from "../../models/Users";
import { organizationPlanInclude, paidPlanOf } from "../../utils/organizationPlan";

export const userCustomerPref = async (
  request: JwtPayload,
  response: Response
) => {
  const userId = request.user.id;
  try {
    const pref = await CustomerPref.findOne({
      where: { userId: userId },
      include: [
        {
          model: Users,
          as: "user", // must match the association alias
          attributes: ["id", "email", "firstName", "lastName"],
          include: [organizationPlanInclude],
        },
      ],
    });
    if (!pref) {
      sendResponse(response, 404, "Not found");
      return;
    }

    const sanitizedPref: any = pref.get({ plain: true });
    delete sanitizedPref.lemlistApiKeyEncrypted;
    if (sanitizedPref.user) {
      const { organization, ...user } = sanitizedPref.user;
      sanitizedPref.user = { ...user, subscriptionName: paidPlanOf({ organization }) };
    }

    sendResponse(response, 200, "successful", sanitizedPref);
    return;
  } catch (error: any) {
    logger.error(error, "Error in userCustomerPref:");
    sendResponse(response, 500, "Internal Server Error", null, error.message);
    return;
  }
};
