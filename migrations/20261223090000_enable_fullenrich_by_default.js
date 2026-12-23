'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.changeColumn('Organizations', 'fullenrich_module', {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      }, { transaction });
      await queryInterface.bulkUpdate('Organizations', { fullenrich_module: true }, {
        fullenrich_module: false,
      }, { transaction });
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.changeColumn('Organizations', 'fullenrich_module', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
  },
};
