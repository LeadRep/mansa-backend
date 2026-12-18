'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('UserLeadReveals')) return;

    await queryInterface.createTable('UserLeadReveals', {
      id: { type: Sequelize.UUID, defaultValue: Sequelize.UUIDV4, primaryKey: true, allowNull: false },
      user_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      lead_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'Leads', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      revealed_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });

    await queryInterface.addConstraint('UserLeadReveals', {
      fields: ['user_id', 'lead_id'],
      type: 'unique',
      name: 'user_lead_reveals_user_id_lead_id_unique',
    });
    await queryInterface.addIndex('UserLeadReveals', ['user_id']);
    await queryInterface.addIndex('UserLeadReveals', ['lead_id']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('UserLeadReveals');
  },
};
