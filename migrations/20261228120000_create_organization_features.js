'use strict';

// Old column on Organizations, new feature name.
const FEATURES = {
  fullenrich_module: 'fullenrich',
  moments_module: 'moments',
  investment_firm: 'investment_firms',
  im_module: 'institutional_leads',
  share_leads: 'lead_actions',
};

module.exports = {
  // The old columns stay until no running version reads them.
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      // The app may have created the table already when it started.
      if (!(await queryInterface.tableExists('organization_features', { transaction }))) {
        await queryInterface.createTable('organization_features', {
          organization_id: {
            type: Sequelize.UUID,
            allowNull: false,
            primaryKey: true,
            references: { model: 'Organizations', key: 'organization_id' },
            onDelete: 'CASCADE',
          },
          feature: { type: Sequelize.STRING(64), allowNull: false, primaryKey: true },
          enabled: { type: Sequelize.BOOLEAN, allowNull: false },
          createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('now()') },
          updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('now()') },
        }, { transaction });
      }
      for (const [column, feature] of Object.entries(FEATURES)) {
        await queryInterface.sequelize.query(`
          INSERT INTO organization_features (organization_id, feature, enabled, "createdAt", "updatedAt")
          SELECT organization_id, '${feature}', ${column}, now(), now() FROM "Organizations"
          ON CONFLICT (organization_id, feature) DO NOTHING;
        `, { transaction });
      }
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const [column, feature] of Object.entries(FEATURES)) {
        await queryInterface.sequelize.query(`
          UPDATE "Organizations" AS o SET ${column} = f.enabled
          FROM organization_features AS f
          WHERE f.organization_id = o.organization_id AND f.feature = '${feature}';
        `, { transaction });
      }
      await queryInterface.dropTable('organization_features', { transaction });
    });
  },
};
