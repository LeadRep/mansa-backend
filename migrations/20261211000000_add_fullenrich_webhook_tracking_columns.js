'use strict';

const tableName = 'FullenrichEnrichmentJobs';

module.exports = {
  async up(queryInterface, Sequelize) {
    const definition = await queryInterface.describeTable(tableName);

    if (!definition.webhook_payload_hash) {
      await queryInterface.addColumn(tableName, 'webhook_payload_hash', {
        type: Sequelize.STRING(64),
        allowNull: true,
        defaultValue: null,
      });
    }

    if (!definition.processed_lead_ids) {
      await queryInterface.addColumn(tableName, 'processed_lead_ids', {
        type: Sequelize.ARRAY(Sequelize.STRING),
        allowNull: false,
        defaultValue: [],
      });
    }
  },

  async down(queryInterface) {
    const definition = await queryInterface.describeTable(tableName);

    if (definition.processed_lead_ids) {
      await queryInterface.removeColumn(tableName, 'processed_lead_ids');
    }

    if (definition.webhook_payload_hash) {
      await queryInterface.removeColumn(tableName, 'webhook_payload_hash');
    }
  },
};
