'use strict';

const IS_FREE = (column) => `LOWER(TRIM(COALESCE(${column}, ''))) IN ('', 'free')`;

/** The app now reads the plan from the organization only, so no paying user may be left on a free one. */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.sequelize.query(`
        UPDATE "Organizations" AS o
        SET plan = paid."subscriptionName",
            "subscriptionStartDate" = paid."subscriptionStartDate",
            "subscriptionEndDate" = paid."subscriptionEndDate"
        FROM (
          SELECT DISTINCT ON (u.organization_id)
            u.organization_id, u."subscriptionName", u."subscriptionStartDate", u."subscriptionEndDate"
          FROM "Users" AS u
          WHERE NOT ${IS_FREE('u."subscriptionName"')}
          ORDER BY u.organization_id, u."subscriptionEndDate" DESC NULLS LAST
        ) AS paid
        WHERE o.organization_id = paid.organization_id AND ${IS_FREE('o.plan')};
      `, { transaction });

      // Payments stored the refresh date on the user, where the monthly job never looked.
      await queryInterface.sequelize.query(`
        UPDATE "Organizations" AS o
        SET next_refresh = COALESCE((
          SELECT MAX(cp."nextRefresh")
          FROM "CustomerPrefs" AS cp
          JOIN "Users" AS u ON u.id = cp."userId"
          WHERE u.organization_id = o.organization_id
        ), NOW())
        WHERE o.next_refresh IS NULL AND NOT ${IS_FREE('o.plan')};
      `, { transaction });
    });
  },

  // The previous values are not kept, and the older code works with the synced ones.
  async down() {},
};
