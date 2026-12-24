'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const runs = await queryInterface.describeTable('MomentRuns');
    const columns = {
      trigger: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'scheduled' },
      started_by: { type: Sequelize.UUID, allowNull: true },
      reason: { type: Sequelize.STRING(30), allowNull: true },
      error: { type: Sequelize.TEXT, allowNull: true },
    };
    for (const [name, definition] of Object.entries(columns)) {
      if (!runs[name]) await queryInterface.addColumn('MomentRuns', name, definition);
    }
  },

  async down(queryInterface) {
    for (const name of ['error', 'reason', 'started_by', 'trigger']) {
      await queryInterface.removeColumn('MomentRuns', name);
    }
  },
};
