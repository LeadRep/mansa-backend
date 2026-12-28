import { DataTypes, Model } from "sequelize";
import { database } from "../configs/database/database";
import Organizations from "./Organizations";

/** A feature switched on or off for one organization. Without a row, the feature's default applies. */
export interface OrganizationFeatureAttributes {
  organization_id: string;
  feature: string;
  enabled: boolean;
}

export class OrganizationFeature extends Model<OrganizationFeatureAttributes> {
  [x: string]: any;
}

OrganizationFeature.init(
  {
    organization_id: {
      type: DataTypes.UUID,
      allowNull: false,
      primaryKey: true,
      references: { model: Organizations, key: "organization_id" },
      onDelete: "CASCADE",
    },
    feature: { type: DataTypes.STRING(64), allowNull: false, primaryKey: true },
    enabled: { type: DataTypes.BOOLEAN, allowNull: false },
  },
  { sequelize: database, tableName: "organization_features", timestamps: true }
);

Organizations.hasMany(OrganizationFeature, { foreignKey: "organization_id", as: "featureRows" });

export default OrganizationFeature;
