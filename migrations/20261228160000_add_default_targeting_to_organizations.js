'use strict';

/** The ICP and buyer persona an organization is onboarded with. New members start from it. */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (!(await queryInterface.describeTable('Organizations')).default_targeting) {
      await queryInterface.addColumn('Organizations', 'default_targeting', { type: Sequelize.JSONB, allowNull: true });
    }
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('Organizations', 'default_targeting');
  },
};
