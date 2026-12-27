'use strict';

/** Directory of the world's investment firms, built from public registers. Separate from "Companies". */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    const { UUID, UUIDV4, STRING, TEXT, INTEGER, BIGINT, BOOLEAN, DATE, ARRAY } = Sequelize;
    const now = Sequelize.fn('NOW');
    const timestamps = {
      createdAt: { type: DATE, allowNull: false, defaultValue: now },
      updatedAt: { type: DATE, allowNull: false, defaultValue: now },
    };
    const facts = {
      name: { type: TEXT, allowNull: false },
      name_key: { type: TEXT, allowNull: false },
      country: { type: STRING(2), allowNull: true },
      city: { type: TEXT, allowNull: true },
      address: { type: TEXT, allowNull: true },
      website: { type: TEXT, allowNull: true },
      domain: { type: STRING, allowNull: true },
      lei: { type: STRING(20), allowNull: true },
      types: { type: ARRAY(TEXT), allowNull: false, defaultValue: [] },
      regulated: { type: BOOLEAN, allowNull: false, defaultValue: false },
      employees: { type: INTEGER, allowNull: true },
      aum_usd: { type: BIGINT, allowNull: true },
    };

    if (!tables.includes('InvestmentFirms')) {
      await queryInterface.createTable('InvestmentFirms', {
        id: { type: UUID, defaultValue: UUIDV4, primaryKey: true, allowNull: false },
        ...facts,
        status: { type: STRING(10), allowNull: false, defaultValue: 'active' },
        ...timestamps,
      });
      await queryInterface.addIndex('InvestmentFirms', ['country', 'name_key'], { name: 'investment_firms_country_name' });
      await queryInterface.addIndex('InvestmentFirms', ['lei'], { name: 'investment_firms_lei' });
      await queryInterface.addIndex('InvestmentFirms', ['domain'], { name: 'investment_firms_domain' });
      await queryInterface.addIndex('InvestmentFirms', ['types'], { name: 'investment_firms_types', using: 'GIN' });
    }
    if (!tables.includes('InvestmentFirmSources')) {
      await queryInterface.createTable('InvestmentFirmSources', {
        source: { type: STRING(40), primaryKey: true, allowNull: false },
        source_id: { type: STRING, primaryKey: true, allowNull: false },
        firm_id: {
          type: UUID, allowNull: false,
          references: { model: 'InvestmentFirms', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE',
        },
        ...facts,
        priority: { type: INTEGER, allowNull: false },
        content_hash: { type: STRING(64), allowNull: false },
        first_seen_at: { type: DATE, allowNull: false },
        last_seen_at: { type: DATE, allowNull: false },
        ended_at: { type: DATE, allowNull: true },
        ...timestamps,
      });
      await queryInterface.addIndex('InvestmentFirmSources', ['firm_id'], { name: 'investment_firm_sources_firm' });
    }
    if (!tables.includes('InvestmentFirmSyncs')) {
      await queryInterface.createTable('InvestmentFirmSyncs', {
        id: { type: UUID, defaultValue: UUIDV4, primaryKey: true, allowNull: false },
        source: { type: STRING(40), allowNull: false },
        status: { type: STRING(10), allowNull: false },
        records: { type: INTEGER, allowNull: true },
        added: { type: INTEGER, allowNull: true },
        changed: { type: INTEGER, allowNull: true },
        ended: { type: INTEGER, allowNull: true },
        error: { type: TEXT, allowNull: true },
        started_at: { type: DATE, allowNull: false },
        finished_at: { type: DATE, allowNull: true },
        ...timestamps,
      });
      await queryInterface.addIndex('InvestmentFirmSyncs', ['source', 'started_at'], { name: 'investment_firm_syncs_source_started' });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('InvestmentFirmSyncs');
    await queryInterface.dropTable('InvestmentFirmSources');
    await queryInterface.dropTable('InvestmentFirms');
  },
};
