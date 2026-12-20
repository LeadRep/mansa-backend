'use strict';

const tableName = 'FullenrichEnrichmentJobs';

module.exports = {
  async up(queryInterface, Sequelize) {
    const definition = await queryInterface.describeTable(tableName);

    if (!definition.release_requested_at) {
      await queryInterface.addColumn(tableName, 'release_requested_at', {
        type: Sequelize.DATE,
        allowNull: true,
        defaultValue: null,
      });
    }

    if (!definition.release_request_id) {
      await queryInterface.addColumn(tableName, 'release_request_id', {
        type: Sequelize.UUID,
        allowNull: true,
        defaultValue: null,
      });
    }

    if (!definition.release_lead_ids) {
      await queryInterface.addColumn(tableName, 'release_lead_ids', {
        type: Sequelize.ARRAY(Sequelize.STRING),
        allowNull: false,
        defaultValue: [],
      });
    }
  },

  async down(queryInterface) {
    const definition = await queryInterface.describeTable(tableName);

    if (definition.release_lead_ids) {
      await queryInterface.removeColumn(tableName, 'release_lead_ids');
    }
    if (definition.release_request_id) {
      await queryInterface.removeColumn(tableName, 'release_request_id');
    }
    if (definition.release_requested_at) {
      await queryInterface.removeColumn(tableName, 'release_requested_at');
    }
  },
};
