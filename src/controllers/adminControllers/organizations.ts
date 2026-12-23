import { Request, Response } from "express";
import Organizations from "../../models/Organizations";
import sendResponse from "../../utils/http/sendResponse";
import logger from "../../logger";

export const updateOrganizationFullenrichModule = async (
  request: Request,
  response: Response
) => {
  try {
    const { organizationId } = request.params;
    const enabled = request.body?.enabled;

    if (typeof enabled !== "boolean") {
      return sendResponse(response, 400, "enabled must be a boolean");
    }

    const organization = await Organizations.findByPk(organizationId);
    if (!organization) {
      return sendResponse(response, 404, "Organization not found");
    }

    await organization.update({ fullenrichModule: enabled });

    return sendResponse(response, 200, "Fullenrich module updated", {
      organization: {
        organization_id: organization.organization_id,
        fullenrichModule: Boolean(organization.fullenrichModule),
      },
    });
  } catch (error: any) {
    logger.error(error, "Update organization Fullenrich module failed:");
    return sendResponse(response, 500, "Internal Server Error", null, error.message);
  }
};
