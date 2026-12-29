import { Op } from "sequelize";
import logger from "../../logger";
import Organizations from "../../models/Organizations";
import { isPaidPlan } from "../organizationPlan";
import { grantMonthlyAllowance } from "./monthlyAllowance";
import { syncSubscription } from "./subscriptions";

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
        // Asks Stripe first, in case a webhook event was missed. Plans set by an admin have no subscription.
        const synced = org.stripeSubscriptionId ? await syncSubscription(org.stripeSubscriptionId) : null;
        if (synced && !synced.paidUp) {
          // Left due on purpose, so a late payment is picked up by the next daily run.
          logger.warn({ organizationId, plan: org.plan }, "Subscription is not paid, allowance not refreshed");
          continue;
        }

        const allowance = await grantMonthlyAllowance(organizationId, synced?.plan ?? org.plan);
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
