'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    const timestamps = {
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    };
    if (!tables.includes('FirmNewsSources')) {
      await queryInterface.createTable('FirmNewsSources', {
        domain: { type: Sequelize.STRING, primaryKey: true, allowNull: false },
        status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'pending' },
        news_url: { type: Sequelize.TEXT, allowNull: true },
        content_hash: { type: Sequelize.STRING(64), allowNull: true },
        error: { type: Sequelize.TEXT, allowNull: true },
        checked_at: { type: Sequelize.DATE, allowNull: true },
        ...timestamps,
      });
    }
    if (!tables.includes('FirmNews')) {
      await queryInterface.createTable('FirmNews', {
        id: { type: Sequelize.UUID, defaultValue: Sequelize.UUIDV4, primaryKey: true, allowNull: false },
        domain: { type: Sequelize.STRING, allowNull: false },
        type: { type: Sequelize.STRING(20), allowNull: false },
        headline: { type: Sequelize.STRING(400), allowNull: false },
        published_on: { type: Sequelize.DATEONLY, allowNull: false },
        source_url: { type: Sequelize.TEXT, allowNull: false },
        ...timestamps,
      });
      await queryInterface.addIndex('FirmNews', ['domain', 'published_on', 'headline'], {
        unique: true,
        name: 'firm_news_domain_date_headline_unique',
      });
    }
    if (!tables.includes('FirmNewsActions')) {
      await queryInterface.createTable('FirmNewsActions', {
        user_id: {
          type: Sequelize.UUID, primaryKey: true, allowNull: false,
          references: { model: 'Users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE',
        },
        news_id: {
          type: Sequelize.UUID, primaryKey: true, allowNull: false,
          references: { model: 'FirmNews', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE',
        },
        status: { type: Sequelize.STRING(20), allowNull: false },
        people_found: { type: Sequelize.INTEGER, allowNull: true },
        ...timestamps,
      });
    }
    const moments = await queryInterface.describeTable('Moments');
    if (!moments.news_id) {
      await queryInterface.addColumn('Moments', 'news_id', {
        type: Sequelize.UUID, allowNull: true,
        references: { model: 'FirmNews', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE',
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`DELETE FROM "Moments" WHERE "type" = 'news'`);
    await queryInterface.removeColumn('Moments', 'news_id');
    await queryInterface.dropTable('FirmNewsActions');
    await queryInterface.dropTable('FirmNews');
    await queryInterface.dropTable('FirmNewsSources');
  },
};
