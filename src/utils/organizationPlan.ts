import Organizations from "../models/Organizations";

/** True for any plan other than free. The plan of an organization covers all its members. */
export const isPaidPlan = (plan?: string | null): boolean =>
  !["", "free"].includes((plan ?? "").trim().toLowerCase());

/** Add to a Users query so `paidPlanOf` can read the plan. */
export const organizationPlanInclude = {
  model: Organizations,
  as: "organization",
  attributes: ["organization_id", "plan", "nextRefresh", "subscriptionStartDate"],
  required: false,
};

/** The paid plan of the user's organization, or null on free. The user must be loaded with its organization. */
export const paidPlanOf = (user: any): string | null => {
  const plan = user?.organization?.plan;
  return isPaidPlan(plan) ? plan : null;
};
