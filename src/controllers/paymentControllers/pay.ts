import { Response } from "express";
import Users from "../../models/Users";
import dotenv from "dotenv";
import { JwtPayload } from "jsonwebtoken";
import Payment from "../../models/Payments";
import { v4 } from "uuid";
import sendResponse from "../../utils/http/sendResponse";
import logger from "../../logger";
import { activateCheckout, cancelReplacedSubscriptions, liveSubscriptions } from "../../utils/services/subscriptions";
import { paidPlanOf } from "../../utils/organizationPlan";
import { isProdEnv } from "../../utils/env";
import { organizationContextInclude, organizationForClient } from "../../utils/organizationContext";

dotenv.config();
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

export const stripeSession = async (plan: string, replaced?: any) => {
  try {
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      allow_promotion_codes: true,
      line_items: [
        {
          price: plan,
          quantity: 1,
        },
      ],
      // The same customer, so the credit for the replaced plan counts for the new one.
      ...(replaced && {
        customer: replaced.customer,
        custom_text: {
          submit: {
            message: "This replaces your current plan, which ends right away. Unused time is credited to your next invoice.",
          },
        },
      }),
      success_url: `${process.env.APP_DOMAIN}/successful-payment?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.APP_DOMAIN}/cancel-payment`,
    });
    return session;
  } catch (error: any) {
    logger.error(error, "Error creating Stripe session:");
    throw error;
  }
};

export const payment = async (request: JwtPayload, response: Response) => {
  let basicMonthly = "";
  let basicYearly = "";
  let starterMonthly = "";
  let starterYearly = "";
  let growthMonthly = "";
  let growthYearly = "";
  let teamMonthly = "";
  let teamYearly = "";
  let scaleMonthly = "";
  let scaleYearly = "";
  let salesRepMonthly = "";
  let salesRepYearly = "";
  let salesTeamMonthly = "";
  let salesTeamYearly = "";
  let salesScaleMonthly = "";
  let salesScaleYearly = "";
  if (isProdEnv()) {
    basicMonthly = "price_1RP4cyJlttlFevLMsbWAahtg";
    basicYearly = "price_1RP4cyJlttlFevLMigbEa2Ek";
    starterMonthly = "price_1RP4eaJlttlFevLMuVo2zImh";
    starterYearly = "price_1RP4fEJlttlFevLM5tegvdNR";
    growthMonthly = "price_1SHiUWJlttlFevLM9jQD0p8J";
    growthYearly = "price_1SHiUWJlttlFevLMX652dOyr";
    teamMonthly = "price_1SHiMoJlttlFevLMLEDJ5xiX";
    teamYearly = "price_1SHiMoJlttlFevLM16jtqMp0";
    scaleMonthly = "price_1RrlThJlttlFevLM7qs7Mod2";
    scaleYearly = "price_1RrlThJlttlFevLMBSpjtdUe";
    salesRepMonthly = "price_1TATzRJlttlFevLM0lXDDO6y";
    salesRepYearly = "price_1TATzRJlttlFevLM5t3FaClw";
    salesTeamMonthly = "price_1TAU0qJlttlFevLM9HpmD1Hg";
    salesTeamYearly = "price_1TAU1VJlttlFevLMfxRoJSm5";
    salesScaleMonthly = "price_1TAU3aJlttlFevLMwh4vqRQp";
    salesScaleYearly = "price_1TAU3aJlttlFevLMksFQzsh1";
  } else {
    basicMonthly = "price_1RP3rtQwj7e0FQ8k5TRLrFOD";
    basicYearly = "price_1RP3w8Qwj7e0FQ8k0PK1ynTJ";
    starterMonthly = "price_1RP3q5Qwj7e0FQ8kVLcj6rRv";
    starterYearly = "price_1RP3xSQwj7e0FQ8kZYhFJdhn";
    growthMonthly = "price_1RP3teQwj7e0FQ8kvtBp90BN";
    growthYearly = "price_1RP3v0Qwj7e0FQ8k7retS6kE";
    teamMonthly = process.env.DEV_TEAM_MONTHLY_PRICE_ID || "";
    teamYearly = process.env.DEV_TEAM_YEARLY_PRICE_ID || "";
    scaleMonthly = process.env.DEV_SCALE_MONTHLY_PRICE_ID || "";
    scaleYearly = process.env.DEV_SCALE_YEARLY_PRICE_ID || "";
  }

  const userId = request.user?.id;
  const { plan } = request.body;
  const planAmount = Number(plan);

  const planMap: Record<number, string> = {
    14: basicMonthly,
    150: basicYearly,
    29: starterMonthly,
    300: starterYearly,
    59: growthMonthly,
    599: growthYearly,
    149: teamMonthly,
    1499: teamYearly,
    349: scaleMonthly,
    3490: scaleYearly,
    1999: salesRepMonthly,
    19990: salesRepYearly,
    8999: salesTeamMonthly,
    89990: salesTeamYearly,
    17999: salesScaleMonthly,
    179990: salesScaleYearly,
  };

  const planId = planMap[planAmount];

  if (!planId) {
    logger.error(
      { planAmount, env: process.env.APP_ENV },
      "No Stripe price ID configured for plan amount",
    );
    return response.status(400).json({
      status: "error",
      method: request.method,
      message: "Unsupported plan selected. Please contact support.",
    });
  }

  try {
    const organizationId = request.organization?.organization_id;
    const [current] = organizationId ? await liveSubscriptions(organizationId) : [];
    const ending = current?.cancel_at_period_end || current?.cancel_at;
    if (current && !ending && current.items?.data?.[0]?.price?.id === planId) {
      return sendResponse(response, 409, "Your organization is already on this plan.");
    }
    const session = await stripeSession(planId, current);
    await Payment.create({
      id: v4(),
      user_id: userId,
      session,
      session_id: session.id,
      plan_id: planId,
      plan_type: ``,
      status: ``,
      plan_start_date: new Date(),
      plan_end_date: new Date(),
      plan_duration: ``,
    });
    response.json({ session });
    return;
  } catch (error: any) {
    logger.error(error, "Error creating Stripe session:");
    response.status(500).json({
      status: `error`,
      method: request.method,
      message: error.message,
    });
    return;
  }
};

/** The user as the app stores it after login. */
const paidUser = async (userId: string) => {
  const user = await Users.findOne({
    where: { id: userId },
    include: [organizationContextInclude],
  });
  const plainUser = user?.get({ plain: true }) as any;
  const organization = organizationForClient(plainUser);
  return {
    ...plainUser,
    password: undefined,
    subscriptionName: paidPlanOf(plainUser),
    organization,
    imModule: Boolean(organization?.imModule),
  };
};

export const successPayment = async (
  request: JwtPayload,
  response: Response,
) => {
  const userId = request.user?.id;
  const sessionID = request.body.sessionId;
  try {
    // A checkout only counts for the person who started it, and only once.
    const ownPayment = sessionID && typeof sessionID === "string"
      ? await Payment.findOne({ where: { session_id: sessionID, user_id: userId } })
      : null;
    if (!ownPayment) {
      return sendResponse(response, 404, "Payment not found");
    }
    const result = await activateCheckout(ownPayment);
    if (result === "unpaid") {
      response.json({ status: `error`, message: "Payment failed" });
      return;
    }
    if (result === "unknown_plan") {
      return sendResponse(response, 500, "Your payment was received, but we couldn't activate your plan. Please contact support.");
    }
    // The plan is active either way. The webhook tries again if this fails.
    await cancelReplacedSubscriptions(ownPayment).catch((error: unknown) => {
      logger.error({ err: error, userId }, "Could not cancel the replaced subscription");
    });
    return sendResponse(response, 200, "Payment Successful", { user: await paidUser(userId) });
  } catch (error: any) {
    logger.error(error, "Error in successPayment:");
    response.status(500).json({
      status: `error`,
      message: `Something went wrong`,
    });
    return;
  }
};

export const customerPortal = async (
  request: JwtPayload,
  response: Response,
) => {
  try {
    const email = request.body.email;

    const customer = await stripe.customers.list({ email: email });
    const customerId = customer.data[0].id;

    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: `https://${process.env.DOMAIN}/alldashboards`,
    });
    if (session.url) {
      return response.status(200).json({
        status: `success`,
        message: "Navigating to Customer Portal",
        url: session.url,
      });
    } else {
      return response.status(400).json({
        status: `error`,
        message: "Unable to access Customer Portal, please login",
      });
    }
  } catch (error: any) {
    logger.error(error, "Error in customerPortal:");
    return response.status(500).json({
      status: `error`,
      message: `Something went wrong, Please try again`,
    });
  }
};
