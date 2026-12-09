'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const definition = await queryInterface.describeTable('Organizations');

    if (!definition.fullenrich_module) {
      await queryInterface.addColumn('Organizations', 'fullenrich_module', {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      });
    }
  },

  async down(queryInterface) {
    const definition = await queryInterface
      .describeTable('Organizations')
      .catch(() => null);

    if (definition?.fullenrich_module) {
      await queryInterface.removeColumn('Organizations', 'fullenrich_module');
    }
  },
};
