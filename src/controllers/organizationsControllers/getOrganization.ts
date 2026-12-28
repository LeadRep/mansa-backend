import { Request, Response } from "express";
import Organizations from "../../models/Organizations";
import sendResponse from "../../utils/http/sendResponse";
import logger from "../../logger";
import Users from "../../models/Users";
import { featuresForClient } from "../../utils/organizationFeatures";

export const getOrganization = async (request: Request, response: Response) => {
    try {
        const { organization_id } = request.params;

        if (!organization_id) {
            return sendResponse(response, 400, "Organization ID is required");
        }

        const org = await Organizations.findOne({
            where: { organization_id },
        });

        if (!org) {
            return sendResponse(response, 404, "Organization not found");
        }

        const users = await Users.findAll(
            {
                where: { organization_id: organization_id },
                // Every member can read this list, so never return whole user records.
                attributes: ["id", "firstName", "lastName", "email", "picture", "orgRole", "isVerified", "createdAt"],
                order: [["createdAt", "ASC"]],
            }
        );
        const userResp = users.map(u => u.get({plain: true}));

        const organization = {
            ...org.get({plain: true}),
            ...(request.organization ? featuresForClient(request.organization.features) : {}),
            users: userResp,
        };

        return sendResponse(response, 200, "Organization retrieved successfully", {
            organization
        });
    } catch (error: any) {
        logger.error(error, "Get Organization Error:");
        return sendResponse(response, 500, "Internal Server Error");
    }
};