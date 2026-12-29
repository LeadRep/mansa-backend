import { QueryTypes, Transaction } from "sequelize";
import { database } from "../../configs/database/database";
import logger from "../../logger";
import { subscriptionNameToRefreshLeads } from "./subscriptionNameToRefreshLeads";

const DEFAULT_ALLOWANCE = 100;

export const allowanceOf = (plan: string) => subscriptionNameToRefreshLeads[plan] ?? DEFAULT_ALLOWANCE;

/** Tops every member of the organization up to the plan's monthly allowance. Never lowers a higher balance. */
export const grantMonthlyAllowance = async (
  organizationId: string,
  plan: string,
  transaction?: Transaction
) => {
  if (subscriptionNameToRefreshLeads[plan] === undefined) {
    logger.warn({ organizationId, plan }, "No allowance configured for plan, using the default");
  }
  const allowance = allowanceOf(plan);
  await database.query(
    `UPDATE "CustomerPrefs"
     SET "refreshLeads" = GREATEST(COALESCE("refreshLeads", 0), :allowance)
     WHERE "userId" IN (SELECT id FROM "Users" WHERE organization_id = :organizationId)`,
    { replacements: { allowance, organizationId }, type: QueryTypes.UPDATE, transaction }
  );
  return allowance;
};
