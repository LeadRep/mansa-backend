'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('FullenrichEnrichmentJobs')) return;

    await queryInterface.createTable('FullenrichEnrichmentJobs', {
      id: { type: Sequelize.UUID, defaultValue: Sequelize.UUIDV4, primaryKey: true, unique: true, allowNull: false },
      user_id: { type: Sequelize.UUID, allowNull: false },
      organization_id: { type: Sequelize.UUID, allowNull: false },
      lead_ids: { type: Sequelize.ARRAY(Sequelize.STRING), allowNull: false, defaultValue: [] },
      enrichment_id: { type: Sequelize.STRING, allowNull: false, unique: true },
      name: { type: Sequelize.STRING(255), allowNull: false },
      status: { type: Sequelize.STRING(50), allowNull: false, defaultValue: 'CREATED' },
      cost_credits: { type: Sequelize.INTEGER, allowNull: true },
      request_payload: { type: Sequelize.JSON, allowNull: true },
      result_payload: { type: Sequelize.JSON, allowNull: true },
      error_message: { type: Sequelize.TEXT, allowNull: true },
      webhook_payload_hash: { type: Sequelize.STRING(64), allowNull: true },
      processed_lead_ids: { type: Sequelize.ARRAY(Sequelize.STRING), allowNull: false, defaultValue: [] },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });

    await queryInterface.addIndex('FullenrichEnrichmentJobs', ['enrichment_id'], { unique: true });
    await queryInterface.addIndex('FullenrichEnrichmentJobs', ['user_id']);
    await queryInterface.addIndex('FullenrichEnrichmentJobs', ['organization_id']);
    await queryInterface.addIndex('FullenrichEnrichmentJobs', ['status']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FullenrichEnrichmentJobs');
  },
};
