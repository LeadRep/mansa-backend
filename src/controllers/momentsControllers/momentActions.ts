import { Request, Response } from "express";
import { v4, validate as isUuid } from "uuid";
import { database } from "../../configs/database/database";
import logger from "../../logger";
import { DealContact } from "../../models/DealContacts";
import Deals from "../../models/Deals";
import Moment, { SKIP_REASONS, SkipReason } from "../../models/Moment";
import MomentSetting, { MOVE_TYPES, MomentSettingAttributes, WINDOW_DAYS } from "../../models/MomentSetting";
import sendResponse from "../../utils/http/sendResponse";
import { createDraft, splitName } from "../../utils/services/moments/draftMessage";
import { createDeal } from "../usersControllers/deals/createDeal";

const MAX_SUBJECT = 300;
const MAX_BODY = 5000;
const MAX_OFFER = 1000;

const publicMoment = (moment: Moment) => {
  const { user_id, organization_id, updatedAt, ...rest } = moment.get({ plain: true }) as any;
  return rest;
};

/** Finds the user's own moment and handles the common errors. */
const withMoment =
  (action: string, handler: (moment: Moment, request: Request, response: Response) => Promise<void>) =>
  async (request: Request, response: Response) => {
    try {
      const { id } = request.params;
      const moment = isUuid(id)
        ? await Moment.findOne({ where: { id, user_id: request.user?.id } })
        : null;
      if (!moment) {
        sendResponse(response, 404, "Moment not found");
        return;
      }
      await handler(moment, request, response);
    } catch (error) {
      logger.error(error, `Moments: ${action} failed`);
      sendResponse(response, 500, `Failed to ${action}`);
    }
  };

const readMessage = (body: any): { draft_subject: string; draft_body: string } | null => {
  const subject = typeof body?.subject === "string" ? body.subject.trim() : "";
  const message = typeof body?.body === "string" ? body.body.trim() : "";
  if (!subject || !message || subject.length > MAX_SUBJECT || message.length > MAX_BODY) return null;
  return { draft_subject: subject, draft_body: message };
};

const INVALID_MESSAGE = `A subject (up to ${MAX_SUBJECT} characters) and message (up to ${MAX_BODY}) are required`;
const ALREADY_HANDLED = "This move was already handled";

export const draftMoment = withMoment("write the draft", async (moment, request, response) => {
  if (moment.status !== "new") {
    sendResponse(response, 409, ALREADY_HANDLED);
    return;
  }
  // A finished draft, which may hold the user's edits, is replaced only on request.
  if (!moment.draft_body || request.body?.rewrite === true) {
    try {
      await createDraft(moment);
    } catch (error: any) {
      logger.error({ momentId: moment.id, message: error?.message }, "Moment draft failed");
      sendResponse(response, 502, "The draft could not be written");
      return;
    }
    await moment.reload();
  }
  sendResponse(response, 200, "Draft ready", { moment: publicMoment(moment) });
});

export const saveMomentDraft = withMoment("save the draft", async (moment, request, response) => {
  const message = readMessage(request.body);
  if (!message) {
    sendResponse(response, 400, INVALID_MESSAGE);
    return;
  }
  const [saved] = await Moment.update(message, { where: { id: moment.id, status: "new" } });
  if (!saved) {
    sendResponse(response, 409, ALREADY_HANDLED);
    return;
  }
  await moment.reload();
  sendResponse(response, 200, "Draft saved", { moment: publicMoment(moment) });
});

const findOrCreateDeal = async (userId: string): Promise<Deals | null> => {
  const deal = await Deals.findOne({ where: { userId } });
  if (deal) return deal;
  await createDeal(userId);
  return Deals.findOne({ where: { userId } });
};

/** Approving saves the final text and adds the person to the pipeline. It sends nothing. */
export const approveMoment = withMoment("approve the move", async (moment, request, response) => {
  const message = readMessage(request.body);
  if (!message) {
    sendResponse(response, 400, INVALID_MESSAGE);
    return;
  }
  const userId = moment.user_id;
  const deal = await findOrCreateDeal(userId);
  const stages: any[] = deal?.stages || [];
  const stage = stages.find((s) => String(s?.name).trim().toLowerCase() === "new") || stages[0];
  if (!deal || !stage) throw new Error("No pipeline stage available");

  const approved = await database.transaction(async (transaction) => {
    // Only one of two simultaneous clicks gets past this update.
    const [updated] = await Moment.update(
      { ...message, status: "approved", skip_reason: null, acted_at: new Date() },
      { where: { id: moment.id, status: "new" }, transaction }
    );
    if (!updated) return false;

    const existing = await DealContact.findOne({
      where: { owner_id: userId, external_id: moment.person_id },
      transaction,
    });
    if (!existing) {
      const order_index = await DealContact.count({
        where: { deal_id: deal.id, stage_id: stage.id, owner_id: userId },
        transaction,
      });
      await DealContact.create(
        {
          id: v4(),
          deal_id: deal.id,
          stage_id: stage.id,
          order_index,
          owner_id: userId,
          external_id: moment.person_id,
          ...splitName(moment.full_name),
          full_name: moment.full_name,
          linkedin_url: moment.linkedin_url,
          title: String(moment.title).slice(0, 255),
          organization: { name: moment.company_name, domain: moment.company_domain },
          deal_value: 0,
        } as any,
        { transaction }
      );
    }
    return true;
  });
  if (!approved) {
    sendResponse(response, 409, ALREADY_HANDLED);
    return;
  }
  await moment.reload();
  sendResponse(response, 200, "Move approved", { moment: publicMoment(moment) });
});

export const skipMoment = withMoment("skip the move", async (moment, request, response) => {
  const reason = request.body?.reason as SkipReason;
  if (!SKIP_REASONS.includes(reason)) {
    sendResponse(response, 400, `reason must be one of: ${SKIP_REASONS.join(", ")}`);
    return;
  }
  const [skipped] = await Moment.update(
    { status: "skipped", skip_reason: reason, acted_at: new Date() },
    { where: { id: moment.id, status: "new" } }
  );
  if (!skipped) {
    sendResponse(response, 409, ALREADY_HANDLED);
    return;
  }
  await moment.reload();
  sendResponse(response, 200, "Move skipped", { moment: publicMoment(moment) });
});

export const restoreMoment = withMoment("restore the move", async (moment, _request, response) => {
  const [restored] = await Moment.update(
    { status: "new", skip_reason: null, acted_at: null },
    { where: { id: moment.id, status: "skipped" } }
  );
  if (!restored) {
    sendResponse(response, 409, "Only a skipped move can be restored");
    return;
  }
  await moment.reload();
  sendResponse(response, 200, "Move restored", { moment: publicMoment(moment) });
});

export const updateMomentSettings = async (request: Request, response: Response) => {
  try {
    const { weekly_email, offer, window_days, move_types } = request.body ?? {};
    const changes: Partial<MomentSettingAttributes> = {};
    if (weekly_email !== undefined) {
      if (typeof weekly_email !== "boolean") {
        sendResponse(response, 400, "weekly_email must be a boolean");
        return;
      }
      changes.weekly_email = weekly_email;
    }
    if (offer !== undefined) {
      if (typeof offer !== "string" || offer.trim().length > MAX_OFFER) {
        sendResponse(response, 400, `offer must be text of up to ${MAX_OFFER} characters`);
        return;
      }
      changes.offer = offer.trim() || null;
    }
    if (window_days !== undefined) {
      if (!WINDOW_DAYS.includes(window_days)) {
        sendResponse(response, 400, `window_days must be one of: ${WINDOW_DAYS.join(", ")}`);
        return;
      }
      changes.window_days = window_days;
    }
    if (move_types !== undefined) {
      if (!MOVE_TYPES.includes(move_types)) {
        sendResponse(response, 400, `move_types must be one of: ${MOVE_TYPES.join(", ")}`);
        return;
      }
      changes.move_types = move_types;
    }
    if (!Object.keys(changes).length) {
      sendResponse(response, 400, "At least one setting is required");
      return;
    }
    const [setting] = await MomentSetting.findOrCreate({ where: { user_id: request.user!.id } });
    await setting.update(changes);
    sendResponse(response, 200, "Settings saved", {
      settings: {
        weekly_email: setting.weekly_email,
        offer: setting.offer ?? null,
        window_days: setting.window_days,
        move_types: setting.move_types,
      },
    });
  } catch (error) {
    logger.error(error, "Moments: saving settings failed");
    sendResponse(response, 500, "Failed to save settings");
  }
};
