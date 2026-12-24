import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";
import Users from "./Users";

export interface MomentSettingAttributes {
  user_id: string;
  weekly_email: boolean;
  last_brief_at: Date | null;
  /** What the user sells, in their own words. Used only to write Moments drafts. */
  offer: string | null;
}

/** One row per user, created when first needed. No row means the defaults. */
export class MomentSetting extends Model<
  MomentSettingAttributes,
  Optional<MomentSettingAttributes, "weekly_email" | "last_brief_at" | "offer">
> {
  [x: string]: any;
}

MomentSetting.init(
  {
    user_id: {
      type: DataTypes.UUID,
      primaryKey: true,
      references: { model: Users, key: "id" },
      onDelete: "CASCADE",
    },
    weekly_email: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    last_brief_at: { type: DataTypes.DATE, allowNull: true },
    offer: { type: DataTypes.TEXT, allowNull: true },
  },
  { sequelize: database, tableName: "MomentSettings", timestamps: true }
);

export default MomentSetting;
