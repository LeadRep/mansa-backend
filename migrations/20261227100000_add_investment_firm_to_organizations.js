'use strict';

/** Shows the "Investment firms" page to an organization. Off until an admin turns it on. */
module.exports = {
  async up(queryInterface, Sequelize) {
    const organizations = await queryInterface.describeTable('Organizations');
    if (!organizations.investment_firm) {
      await queryInterface.addColumn('Organizations', 'investment_firm', {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('Organizations', 'investment_firm');
  },
};
