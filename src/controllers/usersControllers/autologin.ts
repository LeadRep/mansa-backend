import { Request, Response } from "express";
import sendResponse from "../../utils/http/sendResponse";
import Users, { userRole } from "../../models/Users";
import { generateRefreshToken, generateToken } from "../../utils/services/token";
import logger from "../../logger";
import Organizations from "../../models/Organizations";
import { consumeLoginToken } from "../../utils/services/loginLink";
import { paidPlanOf } from "../../utils/organizationPlan";

export const autologin = async (request: Request, response: Response) => {
  try {
    const userId = await consumeLoginToken(request.body?.token);
    if (!userId) {
      sendResponse(response, 401, "This link has expired or has already been used");
      return;
    }
    const user = await Users.findOne({
      where: { id: userId },
      include: [
        {
          model: Organizations,
          as: "organization",
          attributes: ["organization_id", "name", "plan", "imModule", "basicModules", "demoAccount", "shareLeads", "fullenrichModule", "momentsModule", "investmentFirm"],

          required: false,
        },
      ],
    });
    // Admins must always sign in with their credentials.
    if (!user || user.role === userRole.ADMIN) {
      sendResponse(response, 401, "This link has expired or has already been used");
      return;
    }
    const data = { id: user.id, email: user.email, role: user.role };
    const token = generateToken(data);
    const refreshToken = generateRefreshToken(data);

    const plainUser = user.get({ plain: true }) as any;
    const userResponse = {
      ...plainUser,
      password: undefined,
      subscriptionName: paidPlanOf(plainUser),
      imModule: Boolean(plainUser?.organization?.imModule ?? plainUser?.imModule),
    };

    return sendResponse(response, 200, "Login successful", {
      user: userResponse,
      token,
      refreshToken,
    });
  } catch (error: any) {
    logger.error(error, "Error during autologin:");
    sendResponse(response, 500, "Internal Server Error");
    return;
  }
};
