import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";
import Users from "./Users";

export const FIRM_KINDS = ["watch", "hide"] as const;
export type FirmKind = (typeof FIRM_KINDS)[number];

export interface MomentFirmAttributes {
  id: string;
  user_id: string;
  domain: string;
  name: string | null;
  kind: FirmKind;
}

/** A firm the user wants to see first ("watch") or never ("hide"). A firm is on one list only. */
export class MomentFirm extends Model<MomentFirmAttributes, Optional<MomentFirmAttributes, "id">> {
  [x: string]: any;
}

MomentFirm.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    user_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: Users, key: "id" },
      onDelete: "CASCADE",
    },
    domain: { type: DataTypes.STRING, allowNull: false },
    name: { type: DataTypes.STRING, allowNull: true },
    kind: { type: DataTypes.STRING(10), allowNull: false },
  },
  {
    sequelize: database,
    tableName: "MomentFirms",
    timestamps: true,
    indexes: [{ name: "moment_firms_user_domain_unique", unique: true, fields: ["user_id", "domain"] }],
  }
);

export default MomentFirm;
