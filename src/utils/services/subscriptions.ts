import dotenv from "dotenv";
import moment from "moment";
import { Op, Transaction } from "sequelize";
import { database } from "../../configs/database/database";
import { runLeadGeneration } from "../../controllers/leadsController/leadGenSelector";
import logger from "../../logger";
import NewUsersSequence from "../../models/NewUsersSequence";
import Organizations from "../../models/Organizations";
import Payment from "../../models/Payments";
import Users from "../../models/Users";
import { isPaidPlan } from "../organizationPlan";
import { allowanceOf, grantMonthlyAllowance } from "./monthlyAllowance";

dotenv.config();
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

/** Plan names by price in cents. */
const PLAN_BY_AMOUNT: Record<number, string> = {
  1400: "Basic-Monthly",
  15000: "Basic-Yearly",
  2900: "Starter-Monthly",
  30000: "Starter-Yearly",
  5900: "Growth-Monthly",
  59900: "Growth-Yearly",
  14900: "Team-Monthly",
  149900: "Team-Yearly",
  34900: "Scale-Monthly",
  349000: "Scale-Yearly",
  199900: "SalesRep-Monthly",
  1999000: "SalesRep-Yearly",
  899900: "SalesTeam-Monthly",
  8999000: "SalesTeam-Yearly",
  1799900: "SalesScale-Monthly",
  17999000: "SalesScale-Yearly",
};

// While a payment is late Stripe keeps retrying, so the plan stays but gets no new allowance.
const PAID = ["active", "trialing"];
const KEEPS_PLAN = [...PAID, "past_due"];
const ENDED = ["canceled", "unpaid", "incomplete_expired", "paused"];

const describe = (subscription: any) => {
  const item = subscription.items?.data?.[0];
  const price = item?.price ?? subscription.plan;
  const startDate = moment.unix(subscription.start_date).toDate();
  // Newer Stripe versions keep the period on the item.
  const periodEnd = item?.current_period_end ?? subscription.current_period_end;
  return {
    priceId: price?.id as string,
    amount: (price?.unit_amount ?? price?.amount ?? 0) as number,
    plan: PLAN_BY_AMOUNT[price?.unit_amount ?? price?.amount] as string | undefined,
    startDate,
    endDate: moment.unix(periodEnd).toDate(),
  };
};

const inOneMonth = (from?: Date) => moment(from).add(1, "month").startOf("day").toDate();

/** Every subscription members of the organization bought that still runs, newest first. */
export const liveSubscriptions = async (organizationId: string, transaction?: Transaction): Promise<any[]> => {
  const members = await Users.findAll({ where: { organization_id: organizationId }, attributes: ["id"], transaction });
  const payments = await Payment.findAll({
    where: { user_id: { [Op.in]: members.map(({ id }) => id) }, status: "paid" },
    order: [["plan_start_date", "DESC"]],
    transaction,
  });
  const live = [];
  for (const id of new Set(payments.map(({ session }) => (session as any)?.subscription).filter(Boolean))) {
    try {
      const subscription = await stripe.subscriptions.retrieve(id);
      if (KEEPS_PLAN.includes(subscription.status)) live.push(subscription);
    } catch (error: any) {
      if (error?.code !== "resource_missing") throw error;
    }
  }
  return live;
};

/**
 * Ends the subscriptions a new one replaces, so nobody pays twice. Unused time is credited to
 * the customer's next invoice. Safe to repeat, and does nothing for an old checkout.
 */
export const cancelReplacedSubscriptions = async (payment: Payment) => {
  // Read again: activating the checkout has just saved the session with its subscription.
  const saved = await Payment.findByPk(payment.id);
  const current = (saved?.session as any)?.subscription;
  const organization = current && (await Organizations.findOne({ where: { stripeSubscriptionId: current } }));
  if (!organization) return;

  const live = await liveSubscriptions(organization.organization_id);
  if (!live.some(({ id }) => id === current)) return;
  for (const { id, status } of live) {
    if (id === current) continue;
    // Time that was never paid for isn't credited.
    const prorate = PAID.includes(status);
    await stripe.subscriptions.cancel(id, { prorate, invoice_now: prorate });
    logger.info({ organizationId: organization.organization_id, replaced: id, by: current }, "Replaced subscription cancelled");
  }
};

export type CheckoutResult = "activated" | "already_active" | "unpaid" | "unknown_plan";

/** Gives the buyer's organization the plan of a finished checkout, once. */
export const activateCheckout = async (payment: Payment): Promise<CheckoutResult> => {
  if (payment.status === "paid") return "already_active";

  const session = await stripe.checkout.sessions.retrieve(payment.session_id);
  // A promotion code for 100% off needs no payment.
  if (!["paid", "no_payment_required"].includes(session.payment_status) || !session.subscription) return "unpaid";
  const subscription = await stripe.subscriptions.retrieve(session.subscription);
  if (ENDED.includes(subscription.status)) return "unpaid";

  const userId = payment.user_id;
  const { plan, priceId, amount, startDate, endDate } = describe(subscription);
  if (!plan) {
    // Stop before the payment is marked as used, so it can be verified again after a fix.
    logger.error({ userId, priceId, amount }, "Paid subscription has no matching plan");
    return "unknown_plan";
  }

  const activated = await database.transaction(async (transaction) => {
    // The status check makes sure the webhook and the success page can't both grant the plan.
    const [claimed] = await Payment.update(
      {
        session,
        plan_id: priceId,
        plan_type: plan,
        status: "paid",
        plan_start_date: startDate,
        plan_end_date: endDate,
        plan_duration: String(moment(endDate).diff(startDate, "days", true)),
        customer_id: subscription.customer,
      },
      {
        where: { id: payment.id, [Op.or]: [{ status: null }, { status: { [Op.ne]: "paid" } }] } as any,
        transaction,
      }
    );
    if (!claimed) return false;

    const user = await Users.findByPk(userId, { transaction });
    if (!user) throw new Error("User not found");
    await Organizations.update(
      {
        plan,
        stripeSubscriptionId: subscription.id,
        subscriptionStartDate: startDate,
        subscriptionEndDate: endDate,
        nextRefresh: inOneMonth(startDate),
      },
      { where: { organization_id: user.organization_id }, transaction }
    );
    await grantMonthlyAllowance(user.organization_id, plan, transaction);
    return true;
  });
  if (!activated) return "already_active";

  await NewUsersSequence.destroy({ where: { user_id: userId } });
  runLeadGeneration(userId, 24, false, false, "payment").catch((error: unknown) => {
    logger.error({ err: error, userId }, "Payment lead generation failed");
  });
  return "activated";
};

/**
 * Brings the organization in line with its subscription as it is in Stripe right now, so it
 * doesn't matter if events arrive late, twice or in the wrong order. Returns the plan and
 * whether it is paid up, or null when no organization runs on this subscription: that is
 * the case for plans set by an admin and for subscriptions replaced by a newer one.
 */
export const syncSubscription = (subscriptionId: string) =>
  database.transaction(async (transaction): Promise<{ plan: string; paidUp: boolean } | null> => {
    const organization = await Organizations.findOne({
      where: { stripeSubscriptionId: subscriptionId },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (!organization) return null;
    const organizationId = organization.organization_id;

    let subscription = await stripe.subscriptions.retrieve(subscriptionId);
    if (ENDED.includes(subscription.status)) {
      const [other] = await liveSubscriptions(organizationId, transaction);
      if (!other) {
        if (isPaidPlan(organization.plan)) {
          logger.info({ organizationId, plan: organization.plan, status: subscription.status }, "Subscription ended, plan set to free");
          // The link stays: an unpaid subscription comes back once it is paid.
          await organization.update(
            {
              plan: "free",
              nextRefresh: null,
              subscriptionEndDate: subscription.ended_at ? moment.unix(subscription.ended_at).toDate() : new Date(),
            } as any,
            { transaction }
          );
        }
        return { plan: "free", paidUp: false };
      }
      subscription = other;
    }

    const paidUp = PAID.includes(subscription.status);
    if (!KEEPS_PLAN.includes(subscription.status)) return { plan: organization.plan, paidUp };

    const { plan: newPlan, priceId, amount, startDate, endDate } = describe(subscription);
    if (!newPlan) logger.error({ organizationId, priceId, amount }, "Subscription has no matching plan, keeping the current one");
    const previous = organization.plan;
    const plan = newPlan ?? previous;
    const starts = !isPaidPlan(previous) && isPaidPlan(plan);
    await organization.update(
      {
        plan,
        stripeSubscriptionId: subscription.id,
        subscriptionStartDate: startDate,
        subscriptionEndDate: endDate,
        ...(starts ? { nextRefresh: inOneMonth() } : {}),
      },
      { transaction }
    );
    // Renewals are topped up by the monthly refresh. Only a better plan counts right away.
    if (paidUp && plan !== previous && (starts || allowanceOf(plan) > allowanceOf(previous))) {
      await grantMonthlyAllowance(organizationId, plan, transaction);
    }
    return { plan, paidUp };
  });
