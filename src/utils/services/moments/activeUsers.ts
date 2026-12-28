import { Op } from "sequelize";
import Organizations from "../../../models/Organizations";
import Users from "../../../models/Users";
import { featureRowsInclude, featuresOf } from "../../organizationFeatures";

export const ACTIVE_USER_DAYS = 14;

/**
 * Users the weekly jobs may spend money on or email: recently active, not blocked,
 * and in an organization where Moments is on.
 */
export const findActiveMomentUsers = async (): Promise<Users[]> => {
  const organizations = (
    await Organizations.findAll({ attributes: ["organization_id"], include: [featureRowsInclude] })
  ).filter((organization) => {
    const features = featuresOf(organization);
    return features.has("moments") && features.has("fullenrich");
  });
  const users: Users[] = [];
  for (const { organization_id } of organizations) {
    users.push(
      ...(await Users.findAll({
        where: {
          organization_id,
          isBlocked: null,
          // Users who were never seen have no date and are left out too.
          lastSeen: { [Op.gte]: new Date(Date.now() - ACTIVE_USER_DAYS * 24 * 60 * 60 * 1000) },
        },
        attributes: ["id", "email", "firstName"],
        // The shared monthly cap goes to the most recently active users first.
        order: [["lastSeen", "DESC"]],
      }))
    );
  }
  return users;
};
