import { Request, Response } from "express";
import { literal, Op } from "sequelize";
import logger from "../../logger";
import { Leads } from "../../models/Leads";
import FirmNews from "../../models/FirmNews";
import Moment from "../../models/Moment";
import MomentRun from "../../models/MomentRun";
import sendResponse from "../../utils/http/sendResponse";
import { getMomentView, wantedMoves, watchedFirst } from "../../utils/services/moments/view";

const MAX_MOMENTS = 100;

export const getMoments = async (request: Request, response: Response) => {
  try {
    const userId = request.user?.id;
    if (!userId) {
      sendResponse(response, 401, "Unauthorized");
      return;
    }
    const view = await getMomentView(userId);
    const wanted = wantedMoves(view);
    const [moments, lastScan] = await Promise.all([
      Moment.findAll({
        // Unwanted moves leave the review list, but moves the user already handled stay.
        where: {
          user_id: userId,
          ...(wanted.length ? { [Op.or]: [{ status: { [Op.ne]: "new" } }, { [Op.and]: wanted }] } : {}),
        } as any,
        attributes: { exclude: ["user_id", "organization_id", "updatedAt"] },
        // Moves still to review come first, so handled ones cannot push them past the limit.
        order: [[literal(`CASE WHEN "status" = 'new' THEN 0 ELSE 1 END`), "ASC"], ...(watchedFirst(view) as any[])],
        limit: MAX_MOMENTS,
      }),
      MomentRun.findOne({
        where: { user_id: userId, status: "completed", trigger: { [Op.ne]: "news" } },
        attributes: ["finished_at", "people_checked", "moments_found"],
        order: [["started_at", "DESC"]],
      }),
    ]);
    const leads = moments.length
      ? await Leads.findAll({
          where: { owner_id: userId, external_id: { [Op.in]: moments.map((m) => m.person_id) } },
          attributes: ["external_id"],
        })
      : [];
    const newsIds = moments.map((m) => m.news_id).filter(Boolean) as string[];
    const news = newsIds.length
      ? await FirmNews.findAll({ where: { id: { [Op.in]: newsIds } }, attributes: ["id", "headline", "source_url", "published_on"] })
      : [];
    const newsById = new Map(news.map((item) => [item.id, item]));
    const leadIds = new Set(leads.map((lead) => lead.external_id));

    sendResponse(response, 200, "Moments retrieved successfully", {
      moments: moments.map((moment) => ({
        ...moment.get({ plain: true }),
        watched: Boolean(moment.company_domain && view.watch.includes(moment.company_domain)),
        news: (moment.news_id && newsById.get(moment.news_id)) || null,
        already_in_leads: leadIds.has(moment.person_id),
      })),
      lastScan,
      settings: {
        weekly_email: view.weekly_email,
        offer: view.offer,
        window_days: view.window_days,
        move_types: view.move_types,
        has_news: true,
        has_firms: view.watch.length + view.hide.length > 0,
      },
    });
  } catch (error) {
    logger.error(error, "Error retrieving moments");
    sendResponse(response, 500, "Failed to retrieve moments");
  }
};
