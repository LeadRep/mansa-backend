import { loadOrganizationContext } from "./organizationContext";

/** For background work. In a request, read `request.organization.features` instead. */
export const isFullenrichEnabledForUser = async (userId: string): Promise<boolean> =>
  Boolean((await loadOrganizationContext(userId))?.features.has("fullenrich"));
