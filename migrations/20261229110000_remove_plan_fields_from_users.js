'use strict';

const COLUMNS = ['subscriptionName', 'subscriptionStartDate', 'subscriptionEndDate'];

/** Run after the new version is live: older versions can't load users without these columns. */
module.exports = {
  async up(queryInterface) {
    const existing = await queryInterface.describeTable('Users');
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const column of COLUMNS) {
        if (existing[column]) await queryInterface.removeColumn('Users', column, { transaction });
      }
    });
  },

  // Fills the columns from the organization, which has been the only source of the plan.
  async down(queryInterface, Sequelize) {
    const existing = await queryInterface.describeTable('Users');
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const column of COLUMNS) {
        if (existing[column]) continue;
        const type = column === 'subscriptionName' ? Sequelize.STRING : Sequelize.DATE;
        await queryInterface.addColumn('Users', column, { type, allowNull: true }, { transaction });
      }
      await queryInterface.sequelize.query(`
        UPDATE "Users" AS u
        SET "subscriptionName" = o.plan,
            "subscriptionStartDate" = o."subscriptionStartDate",
            "subscriptionEndDate" = o."subscriptionEndDate"
        FROM "Organizations" AS o
        WHERE o.organization_id = u.organization_id AND LOWER(TRIM(o.plan)) NOT IN ('', 'free');
      `, { transaction });
    });
  },
};
