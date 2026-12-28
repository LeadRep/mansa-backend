import Organizations from "../models/Organizations";
import Users from "../models/Users";
import { Feature, featureRowsInclude, featuresForClient, featuresOf } from "./organizationFeatures";

/** The user's organization, with their role in it. userAuth puts it on `request.organization`. */
export interface OrganizationContext {
  organization_id: string;
  name: string | null;
  plan: string;
  nextRefresh: Date | null;
  role: string;
  features: Set<Feature>;
}

/** Add to a Users query so `organizationContextOf` can read the organization. */
export const organizationContextInclude = {
  model: Organizations,
  as: "organization",
  attributes: ["organization_id", "name", "plan", "nextRefresh"],
  required: false,
  include: [featureRowsInclude],
};

export const organizationContextOf = (user: any): OrganizationContext | undefined => {
  const organization = user?.organization;
  if (!organization) return undefined;
  return {
    organization_id: organization.organization_id,
    name: organization.name ?? null,
    plan: organization.plan,
    nextRefresh: organization.nextRefresh ?? null,
    role: user.orgRole || "member",
    features: featuresOf(organization),
  };
};

/** For jobs and admin pages. Requests of the user themself already have `request.organization`. */
export const loadOrganizationContext = async (userId: string): Promise<OrganizationContext | undefined> =>
  organizationContextOf(
    await Users.findByPk(userId, {
      attributes: ["id", "orgRole", "organization_id"],
      include: [organizationContextInclude],
    })
  );

/** The organization as the app stores it after login. */
export const organizationForClient = (user: any) => {
  const organization = organizationContextOf(user);
  if (!organization) return null;
  const { organization_id, name, plan, features } = organization;
  return { organization_id, name, plan, ...featuresForClient(features) };
};
