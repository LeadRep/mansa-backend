import { Request, Response } from "express";
import { randomUUID } from "crypto";
import { isDeepStrictEqual } from "util";
import Users, { userRole } from "../../models/Users";
import { CustomerPref } from "../../models/CustomerPref";
import { FullenrichFilterValidationError, getFullenrichSearchFilters } from "../../utils/fullenrichSearchFilters";
import { newFullenrichSearchState } from "../../utils/fullenrichSearchState";
import sendResponse from "../../utils/http/sendResponse";
import logger from "../../logger";
import { Op } from "sequelize";
import Organizations from "../../models/Organizations";
import { hashPassword } from "../../utils/services/password";
import { v4 } from "uuid";
import { isPaidPlan, paidPlanOf } from "../../utils/organizationPlan";
import { database } from "../../configs/database/database";
import moment from "moment";

export const getAllUsers = async (req: Request, res: Response) => {
    try {
        const page = parseInt(req.query.page as string) || 1;
        const limit = parseInt(req.query.limit as string) || 10;
        const search = req.query.search as string;
        const offset = (page - 1) * limit;

        const whereClause: any = {};
        if (search) {
            whereClause[Op.or] = [
                { firstName: { [Op.iLike]: `%${search}%` } },
                { lastName: { [Op.iLike]: `%${search}%` } },
                { email: { [Op.iLike]: `%${search}%` } },
            ];
        }

        const { count, rows } = await Users.findAndCountAll({
            where: whereClause,
            limit,
            offset,
            order: [["createdAt", "DESC"]]
        });

        sendResponse(res, 200, "Users fetched successfully", {
            users: rows,
            total: count,
            page,
            totalPages: Math.ceil(count / limit),
        });
    } catch (error: any) {
        logger.error(error, "Error in getAllUsers:");
        sendResponse(res, 500, "Internal server error", null, error.message);
    }
};

export const getUserDetails = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const user = await Users.findByPk(id);

        if (!user) {
            sendResponse(res, 404, "User not found", null);
            return;
        }

        const customerPref = await CustomerPref.findOne({ where: { userId: id } });
        const organization = user.organization_id
            ? await Organizations.findByPk(user.organization_id, {
                attributes: ["organization_id", "name", "plan", "momentsModule", "investmentFirm"],
            })
            : null;

        sendResponse(res, 200, "User details fetched successfully", {
            user: { ...user.get({ plain: true }), subscriptionName: paidPlanOf({ organization }) },
            customerPref,
            organization,
        });
    } catch (error: any) {
        logger.error(error, "Error in getUserDetails:");
        sendResponse(res, 500, "Internal server error", null, error.message);
    }
};

export const updateUser = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const updates = req.body;
        const user = await Users.findByPk(id);
        if (!user) {
            sendResponse(res, 404, "User not found", null);
            return;
        }

        await database.transaction(async (transaction) => {
            await user.update(updates, { transaction });
            // The plan field in the admin form is the plan of the whole organization.
            if (updates.subscriptionName === undefined) return;
            const organization = await Organizations.findByPk(user.organization_id, { transaction });
            if (!organization) return;
            const plan = isPaidPlan(updates.subscriptionName) ? updates.subscriptionName.trim() : "free";
            if (plan === organization.plan) return;
            await organization.update({
                plan,
                nextRefresh: isPaidPlan(plan)
                    ? organization.nextRefresh ?? moment().add(1, "month").startOf("day").toDate()
                    : null,
            }, { transaction });
        });
        sendResponse(res, 200, "User updated successfully", user);
    } catch (error: any) {
        logger.error(error, "Error in updateUser:");
        sendResponse(res, 500, "Internal server error", null, error.message);
    }
};

export const updateCustomerPref = async (req: Request, res: Response) => {
    try {
        const { userId } = req.params;
        const updates = req.body;
        if (updates.ICP !== undefined || updates.BP !== undefined) {
            getFullenrichSearchFilters(updates.ICP, updates.BP);
        }

        const customerPref = await CustomerPref.findOne({ where: { userId } });

        if (!customerPref) {
            // Optionally create if not exists, but for now just error
            sendResponse(res, 404, "Customer preferences not found", null);
            return;
        }

        const icp = updates.ICP === undefined ? customerPref.ICP : updates.ICP;
        const bp = updates.BP === undefined ? customerPref.BP : updates.BP;
        if (!isDeepStrictEqual(customerPref.ICP, icp) || !isDeepStrictEqual(customerPref.BP, bp)) {
            updates.fullenrichSearchState = newFullenrichSearchState(icp, bp, randomUUID());
        }
        await customerPref.update(updates);
        sendResponse(res, 200, "Customer preferences updated successfully", customerPref);

    } catch (error: any) {
        if (error instanceof FullenrichFilterValidationError) {
            sendResponse(res, 400, error.message);
            return;
        }
        logger.error(error, "Error in updateCustomerPref:");
        sendResponse(res, 500, "Internal server error", null, error.message);
    }
}

export const createAdmin = async (req: Request, res: Response) => {
    try {
        const { email, password, firstName, lastName } = req.body;

        if (!email || !password || !firstName || !lastName) {
            sendResponse(res, 400, "All fields are required", null);
            return;
        }

        const existingUser = await Users.findOne({ where: { email: email.toLowerCase() } });
        if (existingUser) {
            sendResponse(res, 400, "User already exists", null);
            return;
        }

        const hashedPassword = await hashPassword(password);
        const userId = v4();

        const org = await Organizations.create({
            organization_id: v4(),
            name: "Admin Org",
            plan: "free"
        });

        const user = await Users.create({
            id: userId,
            email: email.toLowerCase(),
            password: hashedPassword,
            firstName,
            lastName,
            role: userRole.ADMIN,
            orgRole: userRole.ADMIN,
            organization_id: org.organization_id,
            isVerified: true
        });

        // Create customer preferences (required for some flows)
        await CustomerPref.create({
            id: v4(),
            userId,
            ICP: {} as any,
            BP: {} as any,
            territories: [],
            // Admins are provisioned with a higher initial refresh allowance than regular users
            refreshLeads: 1000
        });

        sendResponse(res, 200, "Admin created successfully", {
            id: user.id,
            email: user.email,
            role: user.role
        });

    } catch (error: any) {
        logger.error(error, "Error in createAdmin:");
        sendResponse(res, 500, "Internal server error", null, error.message);
    }
};

export const updateOrganizationFullenrichModule = async (
    req: Request,
    res: Response
) => {
    try {
        const { organizationId } = req.params;
        const enabled = req.body?.enabled;

        if (typeof enabled !== "boolean") {
            sendResponse(res, 400, "enabled must be a boolean", null);
            return;
        }

        const organization = await Organizations.findByPk(organizationId);
        if (!organization) {
            sendResponse(res, 404, "Organization not found", null);
            return;
        }

        await organization.update({ fullenrichModule: enabled });

        sendResponse(res, 200, "Fullenrich module updated", {
            organization: {
                organization_id: organization.organization_id,
                fullenrichModule: Boolean(organization.fullenrichModule),
            },
        });
    } catch (error: any) {
        logger.error(error, "Error updating organization Fullenrich module:");
        sendResponse(res, 500, "Internal server error", null, error.message);
    }
};

export const updateOrganizationMomentsModule = async (req: Request, res: Response) => {
    try {
        const enabled = req.body?.enabled;
        if (typeof enabled !== "boolean") {
            sendResponse(res, 400, "enabled must be a boolean");
            return;
        }

        const organization = await Organizations.findByPk(req.params.organizationId);
        if (!organization) {
            sendResponse(res, 404, "Organization not found");
            return;
        }

        await organization.update({ momentsModule: enabled });
        sendResponse(res, 200, "Moments module updated", {
            organization: {
                organization_id: organization.organization_id,
                momentsModule: Boolean(organization.momentsModule),
            },
        });
    } catch (error: any) {
        logger.error(error, "Error updating organization Moments module:");
        sendResponse(res, 500, "Internal server error");
    }
};

export const updateOrganizationInvestmentFirm = async (req: Request, res: Response) => {
    try {
        const enabled = req.body?.enabled;
        if (typeof enabled !== "boolean") {
            sendResponse(res, 400, "enabled must be a boolean");
            return;
        }

        const organization = await Organizations.findByPk(req.params.organizationId);
        if (!organization) {
            sendResponse(res, 404, "Organization not found");
            return;
        }

        await organization.update({ investmentFirm: enabled });
        sendResponse(res, 200, "Investment firms access updated", {
            organization: {
                organization_id: organization.organization_id,
                investmentFirm: Boolean(organization.investmentFirm),
            },
        });
    } catch (error: any) {
        logger.error(error, "Error updating organization investment firms access:");
        sendResponse(res, 500, "Internal server error");
    }
};
