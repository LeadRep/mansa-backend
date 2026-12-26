import { buildFullenrichSearchPayload } from "../../../controllers/fullenrich/fullenrichLeadGen";
import logger from "../../../logger";
import { CustomerPref } from "../../../models/CustomerPref";
import FirmNews, { FirmNewsAction } from "../../../models/FirmNews";
import Moment from "../../../models/Moment";
import { fullenrichService } from "../../http/services/fullenrichService";
import { readPerson } from "./detectMove";
import { CREDITS_PER_PERSON, creditsUsedThisMonth, getMonthlyCreditCap, startRun } from "./scanMoments";

export const PEOPLE_PER_NEWS = 3;

export type NewsPeopleResult =
  | { status: "done"; peopleFound: number }
  | { status: "no_profile" | "busy" | "credit_cap" | "provider_error" };

/** Finds people at the firm who fit the buyer persona, and puts them in the review list. */
export const findPeopleForNews = async (
  userId: string,
  organizationId: string,
  news: FirmNews
): Promise<NewsPeopleResult> => {
  const customerPref = await CustomerPref.findOne({ where: { userId } });
  if (!customerPref) return { status: "no_profile" };
  const persona = { ICP: {}, BP: customerPref.BP } as unknown as CustomerPref;
  const { limit: _limit, offset: _offset, ...filters } = buildFullenrichSearchPayload(persona);
  // Without persona filters this would buy random people at the firm.
  if (!Object.keys(filters).length) return { status: "no_profile" };

  // Also stops a double click from searching twice.
  const run = await startRun(userId, organizationId, { trigger: "news", started_by: null });
  if (!run) return { status: "busy" };
  let pending = 0;
  try {
    const remaining = getMonthlyCreditCap() - (await creditsUsedThisMonth(organizationId));
    const limit = Math.min(PEOPLE_PER_NEWS, Math.floor(remaining / CREDITS_PER_PERSON));
    if (!(limit >= 1)) {
      await run.update({ status: "skipped", reason: "credit_cap", finished_at: new Date() });
      return { status: "credit_cap" };
    }
    pending = limit * CREDITS_PER_PERSON;
    // Saved first, so a crash mid-request still counts against the cap.
    await run.update({ credits_used: pending });
    const response = await fullenrichService.searchPeople({
      ...filters,
      limit,
      offset: 0,
      current_company_domains: [{ value: news.domain, exact_match: true, exclude: false }],
    });
    const people = response.data?.people;
    if (!Array.isArray(people)) throw new Error("FullEnrich returned an invalid people search response");
    const reported = Number(response.data?.metadata?.credits ?? NaN);
    pending = Number.isFinite(reported) && reported >= 0 ? reported : people.length * CREDITS_PER_PERSON;

    const found = people.map(readPerson).filter((person) => person !== null);
    if (found.length) {
      await Moment.bulkCreate(
        found.map((person) => ({
          ...person,
          user_id: userId,
          organization_id: organizationId,
          type: "news" as const,
          company_domain: news.domain,
          previous_title: null,
          previous_company_name: null,
          started_on: news.published_on,
          news_id: news.id,
          source: "fullenrich",
        })),
        { ignoreDuplicates: true }
      );
    }
    await FirmNewsAction.upsert({ user_id: userId, news_id: news.id, status: "searched", people_found: found.length });
    await run.update({
      status: "completed", credits_used: pending, people_checked: people.length,
      moments_found: found.length, finished_at: new Date(),
    });
    return { status: "done", peopleFound: found.length };
  } catch (error: any) {
    // An HTTP error means nothing was returned. Otherwise the request may have been charged.
    if (error?.status) pending = 0;
    logger.error({ userId, newsId: news.id, status: error?.status ?? null, message: error?.message }, "Finding people for news failed");
    await run.update({
      status: "failed", reason: "provider_error", error: String(error?.message ?? error).slice(0, 500),
      credits_used: pending, finished_at: new Date(),
    });
    return { status: "provider_error" };
  }
};
