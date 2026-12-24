import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";
import Users from "./Users";

export const WINDOW_DAYS = [30, 60, 90] as const;
export const DEFAULT_WINDOW_DAYS = 90;
export const MOVE_TYPES = ["all", "new_company", "new_role"] as const;
export type MoveTypes = (typeof MOVE_TYPES)[number];

export interface MomentSettingAttributes {
  user_id: string;
  weekly_email: boolean;
  last_brief_at: Date | null;
  /** What the user sells, in their own words. Used only to write Moments drafts. */
  offer: string | null;
  /** How recently someone must have started the job. */
  window_days: number;
  move_types: MoveTypes;
}

/** One row per user, created when first needed. No row means the defaults. */
export class MomentSetting extends Model<
  MomentSettingAttributes,
  Optional<MomentSettingAttributes, "weekly_email" | "last_brief_at" | "offer" | "window_days" | "move_types">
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
    window_days: { type: DataTypes.INTEGER, allowNull: false, defaultValue: DEFAULT_WINDOW_DAYS },
    move_types: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "all" },
  },
  { sequelize: database, tableName: "MomentSettings", timestamps: true }
);

export default MomentSetting;
