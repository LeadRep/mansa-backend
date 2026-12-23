import { Request, Response } from "express";
import { Op } from "sequelize";
import Companies from "../../models/Companies";
import sendResponse from "../../utils/http/sendResponse";
import logger from "../../logger";
import { searchFullenrichCompanies } from "../fullenrich/fullenrichCompanySearch";
import { isFullenrichEnabledForUser } from "../../utils/fullenrichModule";

type CompanySearchFilters = {
  search: string;
  industry: string;
  city: string;
  country: string;
  minEmployees: number;
  maxEmployees: number;
  minRevenue: number;
  maxRevenue: number;
};

const buildWhereClause = ({
  search,
  industry,
  city,
  country,
  minEmployees,
  maxEmployees,
  minRevenue,
  maxRevenue,
}: CompanySearchFilters) => {
  const whereClause: any = {};

  if (search) {
    whereClause[Op.or] = [
      { name: { [Op.iLike]: `%${search}%` } },
      { industry: { [Op.iLike]: `%${search}%` } },
      { city: { [Op.iLike]: `%${search}%` } },
      { state: { [Op.iLike]: `%${search}%` } },
      { country: { [Op.iLike]: `%${search}%` } },
    ];
  }

  if (industry) {
    whereClause.industry = { [Op.iLike]: `%${industry}%` };
  }

  if (city) {
    whereClause[Op.and] = [
      ...(whereClause[Op.and] || []),
      {
        [Op.or]: [
          { city: { [Op.iLike]: `%${city}%` } },
          { state: { [Op.iLike]: `%${city}%` } },
        ],
      },
    ];
  }

  if (country) {
    whereClause.country = { [Op.iLike]: `%${country}%` };
  }

  if (!Number.isNaN(minEmployees) || !Number.isNaN(maxEmployees)) {
    whereClause.estimated_num_employees = {};
    if (!Number.isNaN(minEmployees)) {
      whereClause.estimated_num_employees[Op.gte] = minEmployees;
    }
    if (!Number.isNaN(maxEmployees)) {
      whereClause.estimated_num_employees[Op.lte] = maxEmployees;
    }
  }

  if (!Number.isNaN(minRevenue) || !Number.isNaN(maxRevenue)) {
    whereClause.organization_revenue = {};
    if (!Number.isNaN(minRevenue)) {
      whereClause.organization_revenue[Op.gte] = minRevenue;
    }
    if (!Number.isNaN(maxRevenue)) {
      whereClause.organization_revenue[Op.lte] = maxRevenue;
    }
  }

  return whereClause;
};

export const userCompanies = async (request: Request, response: Response) => {
  try {
    const page = Number(request.query.page || 1);
    const limit = Number(request.query.limit || 20);
    if (!Number.isSafeInteger(page) || page < 1 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      sendResponse(response, 400, "Page and limit must be positive integers, with limit at most 100.");
      return;
    }
    const offset = (page - 1) * limit;
    const search = String(request.query.search || "").trim();
    const industry = String(request.query.industry || "").trim();
    const city = String(request.query.city || "").trim();
    const country = String(request.query.country || "").trim();
    const minEmployees = Number(request.query.minEmployees);
    const maxEmployees = Number(request.query.maxEmployees);
    const minRevenue = Number(request.query.minRevenue);
    const maxRevenue = Number(request.query.maxRevenue);
    const ranges = [minEmployees, maxEmployees, minRevenue, maxRevenue];
    const rawRanges = [request.query.minEmployees, request.query.maxEmployees, request.query.minRevenue, request.query.maxRevenue];
    if (ranges.some((value, index) =>
          (rawRanges[index] !== undefined && rawRanges[index] !== "" && !Number.isFinite(value)) ||
          (!Number.isNaN(value) && value < 0)) ||
        (!Number.isNaN(minEmployees) && !Number.isInteger(minEmployees)) ||
        (!Number.isNaN(maxEmployees) && !Number.isInteger(maxEmployees)) ||
        (!Number.isNaN(minEmployees) && !Number.isNaN(maxEmployees) && minEmployees > maxEmployees) ||
        (!Number.isNaN(minRevenue) && !Number.isNaN(maxRevenue) && minRevenue > maxRevenue)) {
      sendResponse(response, 400, "Company filter ranges are invalid.");
      return;
    }
    const filters: CompanySearchFilters = {
      search,
      industry,
      city,
      country,
      minEmployees,
      maxEmployees,
      minRevenue,
      maxRevenue,
    };
    const whereClause = buildWhereClause(filters);

    if (search) {
      if (!request.user?.id || !(await isFullenrichEnabledForUser(request.user.id))) {
        sendResponse(response, 403, "FullEnrich is not enabled for this organization");
        return;
      }
      if (offset > 10000) {
        sendResponse(response, 400, "FullEnrich search supports pages up to offset 10,000.");
        return;
      }
      const result = await searchFullenrichCompanies(filters, limit, offset);
      sendResponse(response, 200, "Companies fetched successfully", {
        ...result,
        page,
        totalPages: Math.max(1, Math.ceil(result.total / limit)),
        source: "fullenrich",
      });
      return;
    }

    const { count, rows } = await Companies.findAndCountAll({
      where: whereClause,
      limit,
      offset,
      order: [["createdAt", "DESC"]],
    });
    sendResponse(response, 200, "Companies fetched successfully", {
      companies: rows,
      total: count,
      page,
      totalPages: Math.ceil(count / limit),
    });
  } catch (error: any) {
    logger.error(error, "Error fetching companies for user");
    sendResponse(response, 500, "Internal server error", null, error.message);
  }
};

export const userCompanyFilterOptions = async (
  _request: Request,
  response: Response
) => {
  try {
    const [industryRows, countryRows] = await Promise.all([
      Companies.findAll({
        attributes: ["industry"],
        where: {
          industry: {
            [Op.and]: [{ [Op.not]: null }, { [Op.ne]: "" }],
          },
        },
        group: ["industry"],
        order: [["industry", "ASC"]],
        raw: true,
      }),
      Companies.findAll({
        attributes: ["country"],
        where: {
          country: {
            [Op.and]: [{ [Op.not]: null }, { [Op.ne]: "" }],
          },
        },
        group: ["country"],
        order: [["country", "ASC"]],
        raw: true,
      }),
    ]);

    sendResponse(response, 200, "Company filter options fetched successfully", {
      industries: industryRows
        .map((row: any) => row.industry)
        .filter(Boolean),
      countries: countryRows
        .map((row: any) => row.country)
        .filter(Boolean),
    });
  } catch (error: any) {
    logger.error(error, "Error fetching company filter options");
    sendResponse(response, 500, "Internal server error", null, error.message);
  }
};
