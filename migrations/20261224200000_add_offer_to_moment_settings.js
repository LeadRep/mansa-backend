'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const settings = await queryInterface.describeTable('MomentSettings');
    if (!settings.offer) {
      await queryInterface.addColumn('MomentSettings', 'offer', { type: Sequelize.TEXT, allowNull: true });
    }
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('MomentSettings', 'offer');
  },
};
