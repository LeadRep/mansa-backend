import dotenv from "dotenv";
import { Op } from "sequelize";
import logger from "../../logger";
import Organizations from "../../models/Organizations";
import Payment from "../../models/Payments";
import Users from "../../models/Users";
import { isPaidPlan } from "../organizationPlan";
import { grantMonthlyAllowance } from "./monthlyAllowance";

dotenv.config();
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

/**
 * Asks Stripe whether the plan is still being paid for. Plans set by an admin have no
 * payment, so they count as active. Throws when Stripe can't answer.
 */
const isPlanStillActive = async (organizationId: string, plan: string): Promise<boolean> => {
  const members = await Users.findAll({
    where: { organization_id: organizationId },
    attributes: ["id"],
  });
  const payments = await Payment.findAll({
    where: {
      user_id: { [Op.in]: members.map((member) => member.id) },
      status: "paid",
      plan_type: plan,
    },
    order: [["plan_start_date", "DESC"]],
  });
  const subscriptionIds = [
    ...new Set(payments.map((payment) => (payment.session as any)?.subscription).filter(Boolean)),
  ];
  if (!subscriptionIds.length) return true;
  for (const id of subscriptionIds) {
    const { status } = await stripe.subscriptions.retrieve(id);
    if (status === "active" || status === "trialing") return true;
  }
  return false;
};

export const customerPreferenceAllowanceRefresh = async () => {
  logger.info("Running customerPreferenceAllowanceRefresh...");
  try {
    const dueOrgs = await Organizations.findAll({
      where: { nextRefresh: { [Op.lte]: new Date() } },
    });

    for (const org of dueOrgs) {
      const organizationId = org.organization_id;
      try {
        if (!isPaidPlan(org.plan)) continue;
        // Left due on purpose, so a late payment is picked up by the next daily run.
        if (!(await isPlanStillActive(organizationId, org.plan))) {
          logger.warn({ organizationId, plan: org.plan }, "Subscription is not active, allowance not refreshed");
          continue;
        }

        const allowance = await grantMonthlyAllowance(organizationId, org.plan);
        const nextRefresh = new Date();
        nextRefresh.setMonth(nextRefresh.getMonth() + 1);
        nextRefresh.setHours(0, 0, 0, 0);
        await org.update({ nextRefresh });
        logger.info({ organizationId, allowance }, "Refreshed monthly allowance");
      } catch (innerErr) {
        logger.error({ err: innerErr, organizationId }, "Failed to refresh a monthly allowance");
      }
    }
  } catch (err) {
    logger.error(err, "Error running customerPreferenceAllowanceRefresh");
  }
};
