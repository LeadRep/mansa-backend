import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";
import Users from "./Users";

export type MomentType = "new_company" | "new_role";

export interface MomentAttributes {
  id: string;
  user_id: string;
  organization_id: string;
  person_id: string;
  full_name: string;
  linkedin_url: string | null;
  location: string | null;
  type: MomentType;
  title: string;
  company_name: string;
  company_domain: string | null;
  previous_title: string | null;
  previous_company_name: string | null;
  started_on: string;
  source: string;
}

/** A dated job move, kept separately from Leads, which are deleted when added to a deal. */
export class Moment extends Model<MomentAttributes, Optional<MomentAttributes, "id">> {
  [x: string]: any;
}

Moment.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    user_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: Users, key: "id" },
      onDelete: "CASCADE",
    },
    organization_id: { type: DataTypes.UUID, allowNull: false },
    person_id: { type: DataTypes.STRING, allowNull: false },
    full_name: { type: DataTypes.STRING, allowNull: false },
    linkedin_url: { type: DataTypes.TEXT, allowNull: true },
    location: { type: DataTypes.STRING, allowNull: true },
    type: { type: DataTypes.STRING(20), allowNull: false },
    title: { type: DataTypes.TEXT, allowNull: false },
    company_name: { type: DataTypes.TEXT, allowNull: false },
    company_domain: { type: DataTypes.STRING, allowNull: true },
    previous_title: { type: DataTypes.TEXT, allowNull: true },
    previous_company_name: { type: DataTypes.TEXT, allowNull: true },
    started_on: { type: DataTypes.DATEONLY, allowNull: false },
    source: { type: DataTypes.STRING(20), allowNull: false },
  },
  {
    sequelize: database,
    tableName: "Moments",
    timestamps: true,
    indexes: [
      {
        name: "moments_user_person_start_unique",
        unique: true,
        fields: ["user_id", "person_id", "started_on"],
      },
    ],
  }
);

export default Moment;
