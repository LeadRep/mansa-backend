'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('FirmNewsRuns')) return;
    await queryInterface.createTable('FirmNewsRuns', {
      id: { type: Sequelize.UUID, defaultValue: Sequelize.UUIDV4, primaryKey: true, allowNull: false },
      domain: { type: Sequelize.STRING, allowNull: false },
      trigger: { type: Sequelize.STRING(20), allowNull: false },
      started_by: { type: Sequelize.UUID, allowNull: true },
      status: { type: Sequelize.STRING(20), allowNull: false },
      news_url: { type: Sequelize.TEXT, allowNull: true },
      page_changed: { type: Sequelize.BOOLEAN, allowNull: true },
      news_found: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      news_added: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      error: { type: Sequelize.TEXT, allowNull: true },
      started_at: { type: Sequelize.DATE, allowNull: false },
      finished_at: { type: Sequelize.DATE, allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('FirmNewsRuns', ['started_at'], { name: 'firm_news_runs_started' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FirmNewsRuns');
  },
};
