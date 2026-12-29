import dotenv from "dotenv";
import { Request, Response } from "express";
import logger from "../../logger";
import Payment from "../../models/Payments";
import { activateCheckout, cancelReplacedSubscriptions, syncSubscription } from "../../utils/services/subscriptions";

dotenv.config();
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

/** Needs the raw body: the signature covers the exact bytes Stripe sent. */
export const stripeWebhook = async (request: Request, response: Response) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    logger.error("STRIPE_WEBHOOK_SECRET is not set, Stripe events can't be processed");
    return response.status(500).json({ status: "error", message: "Webhook is not configured" });
  }

  let event: any;
  try {
    event = stripe.webhooks.constructEvent(request.body, request.header("stripe-signature"), secret);
  } catch {
    logger.warn("Stripe webhook refused, invalid signature");
    return response.status(400).json({ status: "error", message: "Invalid signature" });
  }

  const { id: eventId, type } = event;
  try {
    const { id } = event.data.object;
    switch (type) {
      // Also covers customers who close the browser before the success page opens.
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        const payment = await Payment.findOne({ where: { session_id: id } });
        const result = payment ? await activateCheckout(payment) : "not_ours";
        if (payment && (result === "activated" || result === "already_active")) await cancelReplacedSubscriptions(payment);
        logger.info({ eventId, type, result }, "Stripe checkout processed");
        break;
      }
      // Renewals, plan changes, late payments and cancellations.
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const result = await syncSubscription(id);
        logger.info({ eventId, type, result }, "Stripe subscription processed");
        break;
      }
    }
    return response.status(200).json({ received: true });
  } catch (error) {
    // Any other answer than 2xx makes Stripe send the event again later.
    logger.error({ err: error, eventId, type }, "Stripe webhook failed");
    return response.status(500).json({ status: "error", message: "Something went wrong" });
  }
};
