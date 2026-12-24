'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const moments = await queryInterface.describeTable('Moments');
    const columns = {
      status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'new' },
      draft_subject: { type: Sequelize.TEXT, allowNull: true },
      draft_body: { type: Sequelize.TEXT, allowNull: true },
      skip_reason: { type: Sequelize.STRING(30), allowNull: true },
      acted_at: { type: Sequelize.DATE, allowNull: true },
    };
    for (const [name, definition] of Object.entries(columns)) {
      if (!moments[name]) await queryInterface.addColumn('Moments', name, definition);
    }

    const tables = await queryInterface.showAllTables();
    if (!tables.includes('MomentSettings')) {
      await queryInterface.createTable('MomentSettings', {
        user_id: {
          type: Sequelize.UUID,
          primaryKey: true,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onDelete: 'CASCADE',
          onUpdate: 'CASCADE',
        },
        weekly_email: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
        last_brief_at: { type: Sequelize.DATE, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('MomentSettings');
    for (const name of ['acted_at', 'skip_reason', 'draft_body', 'draft_subject', 'status']) {
      await queryInterface.removeColumn('Moments', name);
    }
  },
};
