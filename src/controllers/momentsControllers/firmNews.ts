import { Request, Response } from "express";
import { Op } from "sequelize";
import { validate as isUuid } from "uuid";
import logger from "../../logger";
import FirmNews, { FirmNewsAction, FirmNewsSource } from "../../models/FirmNews";
import MomentFirm from "../../models/MomentFirm";
import Users from "../../models/Users";
import sendResponse from "../../utils/http/sendResponse";
import { NEWS_DAYS } from "../../utils/services/moments/firmNews";
import { findPeopleForNews } from "../../utils/services/moments/newsPeople";

const MAX_NEWS = 100;

export const getFirmNews = async (request: Request, response: Response) => {
  try {
    const userId = request.user!.id;
    const firms = await MomentFirm.findAll({
      where: { user_id: userId, kind: "watch" },
      attributes: ["domain", "name"],
      order: [["domain", "ASC"]],
    });
    const domains = firms.map((firm) => firm.domain);
    const names = new Map(firms.map((firm) => [firm.domain, firm.name]));
    const [news, sources] = domains.length
      ? await Promise.all([
          FirmNews.findAll({
            where: {
              domain: { [Op.in]: domains },
              published_on: { [Op.gte]: new Date(Date.now() - NEWS_DAYS * 86400000).toISOString().slice(0, 10) },
            },
            attributes: ["id", "domain", "type", "headline", "published_on", "source_url"],
            order: [["published_on", "DESC"], ["id", "ASC"]],
            limit: MAX_NEWS,
          }),
          FirmNewsSource.findAll({ where: { domain: { [Op.in]: domains } }, attributes: ["domain", "status"] }),
        ])
      : [[], []];
    const actions = news.length
      ? await FirmNewsAction.findAll({ where: { user_id: userId, news_id: { [Op.in]: news.map((item) => item.id) } } })
      : [];
    const actionOf = new Map(actions.map((action) => [action.news_id, action]));
    const statusOf = new Map(sources.map((source) => [source.domain, source.status]));

    sendResponse(response, 200, "Firm news retrieved", {
      news: news.map((item) => ({
        ...item.get({ plain: true }),
        firm_name: names.get(item.domain) ?? null,
        status: actionOf.get(item.id)?.status ?? "new",
        people_found: actionOf.get(item.id)?.people_found ?? null,
      })),
      firms: domains.map((domain) => ({ domain, name: names.get(domain) ?? null, status: statusOf.get(domain) ?? "pending" })),
    });
  } catch (error) {
    logger.error(error, "Moments: reading firm news failed");
    sendResponse(response, 500, "Failed to read firm news");
  }
};

/** Finds a news item, only if the user watches the firm. */
const withNews =
  (action: string, handler: (news: FirmNews, request: Request, response: Response) => Promise<void>) =>
  async (request: Request, response: Response) => {
    try {
      const { id } = request.params;
      const news = isUuid(id) ? await FirmNews.findByPk(id) : null;
      const watched = news && (await MomentFirm.findOne({
        where: { user_id: request.user!.id, domain: news.domain, kind: "watch" },
      }));
      if (!news || !watched) {
        sendResponse(response, 404, "News not found");
        return;
      }
      await handler(news, request, response);
    } catch (error) {
      logger.error(error, `Moments: ${action} failed`);
      sendResponse(response, 500, `Failed to ${action}`);
    }
  };

const FAILURES = {
  no_profile: [422, "Complete your buyer persona first"],
  credit_cap: [422, "This month's search limit is reached"],
  busy: [409, "Another search is running"],
  provider_error: [502, "The search failed"],
} as const;

export const findNewsPeople = withNews("find people", async (news, request, response) => {
  const userId = request.user!.id;
  const previous = await FirmNewsAction.findOne({ where: { user_id: userId, news_id: news.id, status: "searched" } });
  if (previous) {
    // Already paid for.
    sendResponse(response, 200, "People already found", { people_found: previous.people_found ?? 0 });
    return;
  }
  const user = await Users.findByPk(userId, { attributes: ["organization_id"] });
  const result = await findPeopleForNews(userId, user!.organization_id as string, news);
  if (result.status !== "done") {
    const [code, message] = FAILURES[result.status];
    sendResponse(response, code, message, { reason: result.status });
    return;
  }
  sendResponse(response, 200, "Search finished", { people_found: result.peopleFound });
});

export const skipFirmNews = withNews("skip the news", async (news, request, response) => {
  // A finished search is kept, so restoring cannot lead to paying again.
  await FirmNewsAction.findOrCreate({
    where: { user_id: request.user!.id, news_id: news.id },
    defaults: { user_id: request.user!.id, news_id: news.id, status: "skipped" },
  });
  sendResponse(response, 200, "News skipped");
});

export const restoreFirmNews = withNews("restore the news", async (news, request, response) => {
  await FirmNewsAction.destroy({ where: { user_id: request.user!.id, news_id: news.id, status: "skipped" } });
  sendResponse(response, 200, "News restored");
});
