'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.addColumn('CustomerPrefs', 'fullenrich_search_state', {
        type: Sequelize.JSONB,
        allowNull: true,
      }, { transaction });
      await queryInterface.addColumn('Leads', 'fullenrich_search_cycle_id', {
        type: Sequelize.UUID,
        allowNull: true,
      }, { transaction });
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.removeColumn('Leads', 'fullenrich_search_cycle_id', { transaction });
      await queryInterface.removeColumn('CustomerPrefs', 'fullenrich_search_state', { transaction });
    });
  },
};
