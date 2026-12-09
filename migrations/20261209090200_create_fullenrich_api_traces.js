'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('FullenrichApiTraces')) return;

    await queryInterface.createTable('FullenrichApiTraces', {
      id: { type: Sequelize.UUID, defaultValue: Sequelize.UUIDV4, primaryKey: true, unique: true, allowNull: false },
      direction: { type: Sequelize.STRING(20), allowNull: false },
      operation: { type: Sequelize.STRING(100), allowNull: false },
      method: { type: Sequelize.STRING(10), allowNull: false },
      endpoint: { type: Sequelize.STRING(500), allowNull: false },
      status_code: { type: Sequelize.INTEGER, allowNull: true },
      success: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      request_payload: { type: Sequelize.JSON, allowNull: true },
      response_payload: { type: Sequelize.JSON, allowNull: true },
      error_message: { type: Sequelize.TEXT, allowNull: true },
      user_id: { type: Sequelize.UUID, allowNull: true },
      organization_id: { type: Sequelize.UUID, allowNull: true },
      leadgen_run_id: { type: Sequelize.STRING(64), allowNull: true },
      request_id: { type: Sequelize.STRING(64), allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });

    await queryInterface.addIndex('FullenrichApiTraces', ['user_id']);
    await queryInterface.addIndex('FullenrichApiTraces', ['organization_id']);
    await queryInterface.addIndex('FullenrichApiTraces', ['leadgen_run_id']);
    await queryInterface.addIndex('FullenrichApiTraces', ['operation']);
    await queryInterface.addIndex('FullenrichApiTraces', ['createdAt']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FullenrichApiTraces');
  },
};
