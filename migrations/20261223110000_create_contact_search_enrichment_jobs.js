'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('ContactSearchEnrichmentJobs', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      user_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onDelete: 'CASCADE',
      },
      request_id: { type: Sequelize.UUID, allowNull: false },
      scope: { type: Sequelize.STRING, allowNull: false },
      provider_id: { type: Sequelize.STRING, allowNull: true, unique: true },
      status: { type: Sequelize.STRING, allowNull: false },
      inputs: { type: Sequelize.JSONB, allowNull: false },
      results: { type: Sequelize.JSONB, allowNull: true },
      error_message: { type: Sequelize.TEXT, allowNull: true },
      last_result_poll_at: { type: Sequelize.DATE, allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addConstraint('ContactSearchEnrichmentJobs', {
      fields: ['user_id', 'request_id'],
      type: 'unique',
      name: 'contact_search_enrichment_user_request_unique',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('ContactSearchEnrichmentJobs');
  },
};
