import { Request, Response } from "express";
import logger from "../../logger";
import OrganizationFeature from "../../models/OrganizationFeature";
import Organizations from "../../models/Organizations";
import sendResponse from "../../utils/http/sendResponse";
import { isFeature } from "../../utils/organizationFeatures";

/** Switches one feature on or off for an organization. */
export const updateOrganizationFeature = async (request: Request, response: Response) => {
  try {
    const { organizationId, feature } = request.params;
    const enabled = request.body?.enabled;
    if (typeof enabled !== "boolean") {
      sendResponse(response, 400, "enabled must be a boolean");
      return;
    }
    if (!isFeature(feature)) {
      sendResponse(response, 404, "Feature not found");
      return;
    }
    const organization = await Organizations.findByPk(organizationId, { attributes: ["organization_id"] });
    if (!organization) {
      sendResponse(response, 404, "Organization not found");
      return;
    }
    await OrganizationFeature.upsert({ organization_id: organization.organization_id, feature, enabled });
    sendResponse(response, 200, "Feature updated", { feature, enabled });
  } catch (error) {
    logger.error(error, "Error updating an organization feature:");
    sendResponse(response, 500, "Internal server error");
  }
};
