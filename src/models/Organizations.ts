import { Model, DataTypes } from "sequelize";
import { database } from "../configs/database/database";

export interface OrganizationsAttributes {
    organization_id: string;
    name: string;
    website?: string;
    address?: string;
    country?: string;
    city?: string;
    plan: string;
    subscriptionStartDate?: Date;
    subscriptionEndDate?: Date;
    /** The Stripe subscription that pays for the plan. Empty for free plans and plans set by an admin. */
    stripeSubscriptionId?: string | null;
    nextRefresh?: Date;
    /** The targeting the organization was onboarded with. */
    defaultTargeting?: { ICP: Record<string, unknown>; BP: Record<string, unknown> } | null;
}

export class Organizations extends Model<OrganizationsAttributes> {
    [x: string]: any;
}

Organizations.init(
    {
        organization_id: {
            type: DataTypes.UUID,
            defaultValue: DataTypes.UUIDV4,
            primaryKey: true,
            unique: true,
        },
        name: {
            type: DataTypes.STRING(255),
            allowNull: true,
        },
        website: {
            type: DataTypes.STRING,
            allowNull: true,
            defaultValue: null,
        },
        address: {
            type: DataTypes.STRING,
            allowNull: true,
            defaultValue: null,
        },
        country: {
            type: DataTypes.STRING,
            allowNull: true,
            defaultValue: null,
        },
        city: {
            type: DataTypes.STRING,
            allowNull: true,
            defaultValue: null,
        },
        plan: {
            type: DataTypes.STRING(255),
            allowNull: false,
            defaultValue: "free"
        },
        subscriptionStartDate: {
            type: DataTypes.DATE,
            allowNull: true,
            defaultValue: null,
            validate: {
                isDate: true,
            },
        },
        subscriptionEndDate: {
            type: DataTypes.DATE,
            allowNull: true,
            defaultValue: null,
            validate: {
                isDate: true,
            },
        },
        stripeSubscriptionId: {
            type: DataTypes.STRING,
            allowNull: true,
            field: "stripe_subscription_id",
        },
        nextRefresh: {
          type: DataTypes.DATE,
          allowNull: true,
          defaultValue: null,
          validate: {
            isDate: true,
          },
          field: "next_refresh",
        },
        defaultTargeting: {
          type: DataTypes.JSONB,
          allowNull: true,
          field: "default_targeting",
        },
    },
    {
        sequelize: database,
        tableName: "Organizations",
        timestamps: true
    }
);

export default Organizations;