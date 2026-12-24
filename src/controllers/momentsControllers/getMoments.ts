import { Request, Response } from "express";
import { literal, Op } from "sequelize";
import logger from "../../logger";
import { Leads } from "../../models/Leads";
import Moment from "../../models/Moment";
import MomentRun from "../../models/MomentRun";
import MomentSetting from "../../models/MomentSetting";
import sendResponse from "../../utils/http/sendResponse";

const MAX_MOMENTS = 100;

export const getMoments = async (request: Request, response: Response) => {
  try {
    const userId = request.user?.id;
    if (!userId) {
      sendResponse(response, 401, "Unauthorized");
      return;
    }
    const [moments, lastScan, setting] = await Promise.all([
      Moment.findAll({
        where: { user_id: userId },
        attributes: { exclude: ["user_id", "organization_id", "updatedAt"] },
        // Moves still to review come first, so handled ones cannot push them past the limit.
        order: [[literal(`CASE WHEN "status" = 'new' THEN 0 ELSE 1 END`), "ASC"], ["started_on", "DESC"], ["createdAt", "DESC"]],
        limit: MAX_MOMENTS,
      }),
      MomentRun.findOne({
        where: { user_id: userId, status: "completed" },
        attributes: ["finished_at", "people_checked", "moments_found"],
        order: [["started_at", "DESC"]],
      }),
      MomentSetting.findByPk(userId, { attributes: ["weekly_email", "offer"] }),
    ]);
    const leads = moments.length
      ? await Leads.findAll({
          where: { owner_id: userId, external_id: { [Op.in]: moments.map((m) => m.person_id) } },
          attributes: ["external_id"],
        })
      : [];
    const leadIds = new Set(leads.map((lead) => lead.external_id));

    sendResponse(response, 200, "Moments retrieved successfully", {
      moments: moments.map((moment) => ({
        ...moment.get({ plain: true }),
        already_in_leads: leadIds.has(moment.person_id),
      })),
      lastScan,
      settings: { weekly_email: setting?.weekly_email ?? true, offer: setting?.offer ?? null },
    });
  } catch (error) {
    logger.error(error, "Error retrieving moments");
    sendResponse(response, 500, "Failed to retrieve moments");
  }
};
