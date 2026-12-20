'use strict';

const tableName = 'FullenrichEnrichmentJobs';

module.exports = {
  async up(queryInterface, Sequelize) {
    const definition = await queryInterface.describeTable(tableName);
    if (!definition.results_ingested_at) {
      await queryInterface.addColumn(tableName, 'results_ingested_at', {
        type: Sequelize.DATE,
        allowNull: true,
        defaultValue: null,
      });
    }
    if (!definition.last_result_poll_at) {
      await queryInterface.addColumn(tableName, 'last_result_poll_at', {
        type: Sequelize.DATE,
        allowNull: true,
        defaultValue: null,
      });
    }
  },

  async down(queryInterface) {
    const definition = await queryInterface.describeTable(tableName);
    if (definition.last_result_poll_at) {
      await queryInterface.removeColumn(tableName, 'last_result_poll_at');
    }
    if (definition.results_ingested_at) {
      await queryInterface.removeColumn(tableName, 'results_ingested_at');
    }
  },
};
