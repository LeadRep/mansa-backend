'use strict';

/** Run before starting the version with the Stripe webhook. */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      if (!(await queryInterface.describeTable('Organizations')).stripe_subscription_id) {
        await queryInterface.addColumn('Organizations', 'stripe_subscription_id', { type: Sequelize.STRING, allowNull: true }, { transaction });
      }
      // The latest payment for the plan the organization has now. A plan nobody paid for was set by an admin.
      await queryInterface.sequelize.query(`
        UPDATE "Organizations" AS o
        SET stripe_subscription_id = paid.subscription
        FROM (
          SELECT DISTINCT ON (u.organization_id, p.plan_type)
            u.organization_id, p.plan_type, p.session->>'subscription' AS subscription
          FROM "Payment" AS p
          JOIN "Users" AS u ON u.id::text = p.user_id
          WHERE p.status = 'paid' AND p.session->>'subscription' IS NOT NULL
          ORDER BY u.organization_id, p.plan_type, p.plan_start_date DESC
        ) AS paid
        WHERE o.organization_id = paid.organization_id AND o.plan = paid.plan_type AND o.stripe_subscription_id IS NULL;
      `, { transaction });

      // A plan name on the user, even "free", kept them out of the emails for new users. That
      // name goes away, so mark those emails as sent.
      if ((await queryInterface.describeTable('Users')).subscriptionName) {
        await queryInterface.sequelize.query(`
          INSERT INTO "NewUsersSequence" (id, email, user_id, first_sequence, second_sequence, third_sequence, "createdAt", "updatedAt")
          SELECT gen_random_uuid(), u.email, u.id::text, done.step, done.step, done.step, NOW(), NOW()
          FROM "Users" AS u, (SELECT jsonb_build_object('date', NOW(), 'status', 'sent') AS step) AS done
          WHERE u."subscriptionName" IS NOT NULL AND u.email IS NOT NULL
          ON CONFLICT DO NOTHING;
        `, { transaction });
      }
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('Organizations', 'stripe_subscription_id');
  },
};
