'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const jobs = await queryInterface.describeTable('FullenrichEnrichmentJobs');
    const columns = {
      first_webhook_at: { type: Sequelize.DATE, allowNull: true },
      last_webhook_at: { type: Sequelize.DATE, allowNull: true },
      webhook_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
    };
    for (const [name, definition] of Object.entries(columns)) {
      if (!jobs[name]) await queryInterface.addColumn('FullenrichEnrichmentJobs', name, definition);
    }
  },

  async down(queryInterface) {
    for (const name of ['webhook_count', 'last_webhook_at', 'first_webhook_at']) {
      await queryInterface.removeColumn('FullenrichEnrichmentJobs', name);
    }
  },
};
