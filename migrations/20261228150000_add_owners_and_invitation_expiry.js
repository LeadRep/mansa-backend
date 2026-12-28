'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      // Whoever created an organization was saved as an admin. The first admin becomes its owner.
      await queryInterface.sequelize.query(`
        UPDATE "Users" SET "orgRole" = 'owner'
        WHERE id IN (
          SELECT DISTINCT ON (organization_id) id FROM "Users" AS u
          WHERE "orgRole" = 'admin' AND NOT EXISTS (
            SELECT 1 FROM "Users" AS o WHERE o.organization_id = u.organization_id AND o."orgRole" = 'owner'
          )
          ORDER BY organization_id, "createdAt", id
        );
      `, { transaction });
      // No earlier migration added this column, so older databases may not have it.
      if (!(await queryInterface.describeTable('Invitations')).expiryAt) {
        await queryInterface.addColumn('Invitations', 'expiryAt', { type: Sequelize.DATE, allowNull: true }, { transaction });
      }
      // The email always said 14 days, but nothing enforced it.
      await queryInterface.sequelize.query(`
        UPDATE "Invitations" SET "expiryAt" = "updatedAt" + INTERVAL '14 days'
        WHERE status = 'pending' AND "expiryAt" IS NULL;
      `, { transaction });
    });
  },

  // Older versions ignore the expiry dates, so they can stay.
  async down(queryInterface) {
    await queryInterface.sequelize.query(`UPDATE "Users" SET "orgRole" = 'admin' WHERE "orgRole" = 'owner';`);
  },
};
