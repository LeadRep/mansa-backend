import { NextFunction, Request, Response } from "express";
import sendResponse from "../utils/http/sendResponse";
import { Feature, FEATURES } from "../utils/organizationFeatures";

/** Rejects the request unless the feature is on for the user's organization. Use after userAuth. */
export const requireFeature = (
  feature: Feature,
  // For pages that the app shows to everyone in the test environment.
  { openInTest = false }: { openInTest?: boolean } = {}
) => (request: Request, response: Response, next: NextFunction) => {
  if (request.organization?.features.has(feature)) return next();
  if (openInTest && process.env.APP_ENV === "test") return next();
  sendResponse(response, 403, `${FEATURES[feature].name} is not enabled for your organization`);
};

/**
 * Rejects the request unless the organization in the URL is the user's own and
 * they have the role there. Use after userAuth, on routes with :organization_id.
 */
export const requireOrgRole = (role: "member" | "admin") => (
  request: Request,
  response: Response,
  next: NextFunction
) => {
  const organization = request.organization;
  const isMember = Boolean(organization && organization.organization_id === request.params.organization_id);
  if (!isMember || (role === "admin" && !["owner", "admin"].includes(organization!.role))) {
    sendResponse(response, 403, role === "admin" ? "Only organization admins can do this" : "Forbidden: insufficient permissions");
    return;
  }
  next();
};
