'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const settings = await queryInterface.describeTable('MomentSettings');
    if (!settings.window_days) {
      await queryInterface.addColumn('MomentSettings', 'window_days', {
        type: Sequelize.INTEGER, allowNull: false, defaultValue: 90,
      });
    }
    if (!settings.move_types) {
      await queryInterface.addColumn('MomentSettings', 'move_types', {
        type: Sequelize.STRING(20), allowNull: false, defaultValue: 'all',
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('MomentSettings', 'move_types');
    await queryInterface.removeColumn('MomentSettings', 'window_days');
  },
};
