import { Request, Response } from "express";
import Users from "../../models/Users";
import sendResponse from "../../utils/http/sendResponse";
import { verifyPassword } from "../../utils/services/password";
import {
  generateRefreshToken,
  generateToken,
} from "../../utils/services/token";
import { verifyGoogleToken } from "../../utils/services/verifyGoogleToken";
import { verifyMicrosoftToken } from "../../utils/services/verifyMicrosoftToken";
import logger from "../../logger";
import Organizations from "../../models/Organizations";
import { paidPlanOf } from "../../utils/organizationPlan";

export const loginUser = async (request: Request, response: Response) => {
  try {
    const { email, password, google, microsoft } = request.body;

    let userEmail = email;

    // Handle Google Login
    if (google) {
      const googleDetails = await verifyGoogleToken(google);
      userEmail = googleDetails.email;
    }

    // Handle Microsoft Login
    if (microsoft) {
      const microsoftDetails = await verifyMicrosoftToken(microsoft);
      userEmail = microsoftDetails.preferred_username || "";
    }

    const user = await Users.findOne({
      where: { email: userEmail.trim().toLowerCase() },
      include: [
        {
          model: Organizations,
          as: "organization",
attributes: ["organization_id", "name", "plan", "imModule", "basicModules", "demoAccount", "shareLeads", "fullenrichModule", "momentsModule", "investmentFirm"],

          required: false,
        },
      ],
    });

    if (!user) {
      return sendResponse(response, 400, `${userEmail.trim().toLowerCase()} not found`);
    }

    // If it's an OAuth login, skip password check
    if (!google && !microsoft) {
      const isPasswordValid = await verifyPassword(password, user.password);
      if (!isPasswordValid) {
        return sendResponse(response, 400, "Incorrect password");
      }
    }

    const data = { id: user.id, email: user.email, role: user.role };
    const token = generateToken(data);
    const refreshToken = generateRefreshToken(data);

    const plainUser = user.get({ plain: true }) as any;
    const userResponse = {
      ...plainUser,
      password: undefined,
      subscriptionName: paidPlanOf(plainUser),
      // Keep a flattened fallback for older frontend checks.
      imModule: Boolean(plainUser?.organization?.imModule ?? plainUser?.imModule),
    };

    return sendResponse(response, 200, "Login successful", {
      user: userResponse,
      token,
      refreshToken,
    });
  } catch (error: any) {
    logger.error(error, "Login Error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};
