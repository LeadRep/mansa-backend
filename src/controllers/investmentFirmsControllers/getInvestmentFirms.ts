import { Request, Response } from "express";
import { col, fn, literal, Op, WhereOptions } from "sequelize";
import logger from "../../logger";
import { InvestmentFirm } from "../../models/InvestmentFirm";
import sendResponse from "../../utils/http/sendResponse";
import { nameKey } from "../../utils/services/firmDirectory/normalize";
import { FIRM_TYPES, FirmType } from "../../utils/services/firmDirectory/types";

export const PAGE_SIZE = 50;
const MAX_PAGE = 10000;
const MAX_SEARCH = 100;

type Filters = { search?: string; type?: FirmType; country?: string };

const conditions = ({ search, type, country }: Filters): WhereOptions => {
  const all: WhereOptions[] = [{ status: "active" }];
  if (search) {
    const key = nameKey(search);
    const domain = search.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[\\%_]/g, "\\$&");
    all.push({
      [Op.or]: [{ domain: { [Op.like]: `${domain}%` } }, ...(key ? [{ name_key: { [Op.like]: `%${key}%` } }] : [])],
    });
  }
  if (type) all.push({ types: { [Op.contains]: [type] } });
  if (country) all.push({ country });
  return { [Op.and]: all };
};

/** One page of firms, with the number of firms per category and per country for the filters. */
export const listInvestmentFirms = async (filters: Filters, page: number) => {
  const where = conditions(filters);
  const [total, firms, types, countries] = await Promise.all([
    InvestmentFirm.count({ where }),
    InvestmentFirm.findAll({
      where,
      attributes: ["id", "name", "country", "city", "domain", "types", "regulated", "employees", "aum_usd"],
      order: [literal('"aum_usd" DESC NULLS LAST'), ["name_key", "ASC"], ["id", "ASC"]],
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
      raw: true,
    }),
    // Each filter counts what it would show, so its own choice is left out.
    InvestmentFirm.findAll({
      where: conditions({ ...filters, type: undefined }),
      attributes: [[fn("unnest", col("types")), "type"], [fn("COUNT", literal("*")), "count"]],
      group: [literal("1") as any],
      raw: true,
    }),
    InvestmentFirm.findAll({
      where: { [Op.and]: [conditions({ ...filters, country: undefined }), { country: { [Op.ne]: null } }] },
      attributes: ["country", [fn("COUNT", literal("*")), "count"]],
      group: ["country"],
      raw: true,
    }),
  ]);
  const typeCounts = new Map((types as any[]).map((row) => [row.type, Number(row.count)]));
  return {
    firms: (firms as any[]).map((firm) => ({ ...firm, aum_usd: firm.aum_usd === null ? null : Number(firm.aum_usd) })),
    total,
    page,
    pageSize: PAGE_SIZE,
    types: FIRM_TYPES.map((type) => ({ type, count: typeCounts.get(type) ?? 0 })),
    countries: (countries as any[]).map((row) => ({ country: row.country, count: Number(row.count) })),
  };
};

export const getInvestmentFirms = async (request: Request, response: Response) => {
  try {
    const { search = "", type = "", country = "", page = "1" } = request.query;
    const pageNumber = Number(page);
    if (
      typeof search !== "string" || search.length > MAX_SEARCH ||
      typeof type !== "string" || (type && !FIRM_TYPES.includes(type as FirmType)) ||
      typeof country !== "string" || (country && !/^[A-Z]{2}$/.test(country)) ||
      !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > MAX_PAGE
    ) {
      sendResponse(response, 400, "Invalid search, type, country or page");
      return;
    }
    const filters = { search: search.trim() || undefined, type: (type as FirmType) || undefined, country: country || undefined };
    sendResponse(response, 200, "Investment firms retrieved", await listInvestmentFirms(filters, pageNumber));
  } catch (error) {
    logger.error(error, "Reading investment firms failed");
    sendResponse(response, 500, "Failed to read investment firms");
  }
};
