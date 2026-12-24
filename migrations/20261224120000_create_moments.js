'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const organizations = await queryInterface.describeTable('Organizations');
    if (!organizations.moments_module) {
      await queryInterface.addColumn('Organizations', 'moments_module', {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      });
    }

    const tables = await queryInterface.showAllTables();
    const id = { type: Sequelize.UUID, defaultValue: Sequelize.UUIDV4, primaryKey: true, allowNull: false };
    const owner = {
      user_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      organization_id: { type: Sequelize.UUID, allowNull: false },
    };
    const timestamps = {
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    };

    if (!tables.includes('Moments')) {
      await queryInterface.createTable('Moments', {
        id,
        ...owner,
        person_id: { type: Sequelize.STRING, allowNull: false },
        full_name: { type: Sequelize.STRING, allowNull: false },
        linkedin_url: { type: Sequelize.TEXT, allowNull: true },
        location: { type: Sequelize.STRING, allowNull: true },
        type: { type: Sequelize.STRING(20), allowNull: false },
        title: { type: Sequelize.TEXT, allowNull: false },
        company_name: { type: Sequelize.TEXT, allowNull: false },
        company_domain: { type: Sequelize.STRING, allowNull: true },
        previous_title: { type: Sequelize.TEXT, allowNull: true },
        previous_company_name: { type: Sequelize.TEXT, allowNull: true },
        started_on: { type: Sequelize.DATEONLY, allowNull: false },
        source: { type: Sequelize.STRING(20), allowNull: false },
        ...timestamps,
      });
      await queryInterface.addIndex('Moments', ['user_id', 'person_id', 'started_on'], {
        unique: true,
        name: 'moments_user_person_start_unique',
      });
    }

    if (!tables.includes('MomentRuns')) {
      await queryInterface.createTable('MomentRuns', {
        id,
        ...owner,
        status: { type: Sequelize.STRING(20), allowNull: false },
        credits_used: { type: Sequelize.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
        people_checked: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        moments_found: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        started_at: { type: Sequelize.DATE, allowNull: false },
        finished_at: { type: Sequelize.DATE, allowNull: true },
        ...timestamps,
      });
      await queryInterface.addIndex('MomentRuns', ['organization_id', 'started_at'], {
        name: 'moment_runs_organization_started',
      });
      await queryInterface.addIndex('MomentRuns', ['organization_id'], {
        unique: true,
        name: 'moment_runs_one_running_per_organization',
        where: { status: 'running' },
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('MomentRuns');
    await queryInterface.dropTable('Moments');
    await queryInterface.removeColumn('Organizations', 'moments_module');
  },
};
