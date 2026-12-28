import { Response } from "express";
import Users from "../../models/Users";
import dotenv from "dotenv";
import { JwtPayload } from "jsonwebtoken";
import Payment from "../../models/Payments";
import { v4 } from "uuid";
import moment from "moment";
import sendResponse from "../../utils/http/sendResponse";
import NewUsersSequence from "../../models/NewUsersSequence";
import logger from "../../logger";
import { runLeadGeneration } from "../leadsController/leadGenSelector";
import { grantMonthlyAllowance } from "../../utils/services/monthlyAllowance";
import { paidPlanOf } from "../../utils/organizationPlan";
import { database } from "../../configs/database/database";
import { Op } from "sequelize";
import Organizations from "../../models/Organizations";
import { isProdEnv } from "../../utils/env";
import { organizationContextInclude, organizationForClient } from "../../utils/organizationContext";

dotenv.config();
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

export const stripeSession = async (plan: string) => {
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
    const session = await stripeSession(planId);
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
    if (ownPayment.status === "paid") {
      return sendResponse(response, 200, "Payment Successful", { user: await paidUser(userId) });
    }

    const session = await stripe.checkout.sessions.retrieve(sessionID);
    if (session.payment_status === "paid") {
      const subscriptionId = session.subscription;
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      const planId = subscription.plan.id;

      const amount = subscription.plan.amount ?? 0;
      let planType = "";
      if (amount === 1400) planType = "Basic-Monthly";
      if (amount === 15000) planType = "Basic-Yearly";
      if (amount === 2900) planType = "Starter-Monthly";
      if (amount === 30000) planType = "Starter-Yearly";
      if (amount === 5900) planType = "Growth-Monthly";
      if (amount === 59900) planType = "Growth-Yearly";
      if (amount === 14900) planType = "Team-Monthly";
      if (amount === 149900) planType = "Team-Yearly";
      if (amount === 34900) planType = "Scale-Monthly";
      if (amount === 349000) planType = "Scale-Yearly";
      if(amount === 199900) planType = "SalesRep-Monthly";
      if(amount === 1999000) planType = "SalesRep-Yearly";
       if(amount === 899900) planType = "SalesTeam-Monthly";
      if(amount === 8999000) planType = "SalesTeam-Yearly";
      if(amount === 1799900) planType = "SalesScale-Monthly";
      if(amount === 17999000) planType = "SalesScale-Yearly";

      if (!planType) {
        // Stop before the payment is marked as used, so it can be verified again after a fix.
        logger.error({ userId, planId, amount }, "Paid subscription has no matching plan");
        return sendResponse(response, 500, "Your payment was received, but we couldn't activate your plan. Please contact support.");
      }

      const startDate = new Date(
        moment.unix(subscription.start_date).toDate().toISOString(),
      );
      let endDate: Date;
      if (subscription.plan.interval === "month") {
        endDate = moment(startDate).add(1, "month").toDate();
      } else {
        endDate = moment(startDate).add(1, "year").toDate();
      }
      const durationInMilliseconds = endDate.getTime() - startDate.getTime();
      const durationInDays = moment
        .duration(durationInMilliseconds, "milliseconds")
        .asDays();

      const activated = await database.transaction(async (transaction) => {
        // The status check makes sure two requests at once can't both grant the plan.
        const [claimed] = await Payment.update(
          {
            session,
            plan_id: planId,
            plan_type: planType,
            status: session.payment_status,
            plan_start_date: startDate,
            plan_end_date: endDate,
            plan_duration: String(durationInDays),
            customer_id: subscription.customer,
          },
          {
            where: {
              id: ownPayment.id,
              [Op.or]: [{ status: null }, { status: { [Op.ne]: "paid" } }],
            } as any,
            transaction,
          },
        );
        if (!claimed) return false;

        const user = await Users.findByPk(userId, { transaction });
        if (!user) throw new Error("User not found");
        await user.update(
          {
            subscriptionStartDate: startDate,
            subscriptionEndDate: endDate,
            subscriptionName: planType,
          },
          { transaction },
        );
        await Organizations.update(
          {
            plan: planType,
            subscriptionStartDate: startDate,
            subscriptionEndDate: endDate,
            nextRefresh: moment(startDate).add(1, "month").startOf("day").toDate(),
          },
          { where: { organization_id: user.organization_id }, transaction },
        );
        await grantMonthlyAllowance(user.organization_id, planType, transaction);
        return true;
      });
      if (!activated) {
        return sendResponse(response, 200, "Payment Successful", { user: await paidUser(userId) });
      }

      const userInSequence = await NewUsersSequence.findOne({
        where: { user_id: userId },
      });
      if (userInSequence) {
        await NewUsersSequence.destroy({ where: { user_id: userId } });
      }

      sendResponse(response, 200, "Payment Successful", { user: await paidUser(userId) });
      runLeadGeneration(userId, 24, false, false, "payment").catch((error: unknown) => {
        logger.error({ err: error, userId }, "Payment lead generation failed");
      });
      return;
    } else {
      response.json({
        status: `error`,
        message: "Payment failed",
      });
      return;
    }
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
