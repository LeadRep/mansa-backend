import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";
import Users from "./Users";

export type MomentRunStatus = "running" | "completed" | "skipped" | "failed";

export type MomentRunTrigger = "scheduled" | "admin" | "script" | "news";

export interface MomentRunAttributes {
  id: string;
  user_id: string;
  organization_id: string;
  status: MomentRunStatus;
  credits_used: number;
  people_checked: number;
  moments_found: number;
  started_at: Date;
  finished_at: Date | null;
  trigger: MomentRunTrigger;
  /** The admin who started it, if any. */
  started_by: string | null;
  /** Why it was skipped or failed. */
  reason: string | null;
  error: string | null;
}

type MomentRunCreationAttributes = Optional<
  MomentRunAttributes,
  "id" | "credits_used" | "people_checked" | "moments_found" | "finished_at" | "trigger" | "started_by" | "reason" | "error"
>;

/** One scan. Used for the monthly credit cap and to stop overlapping scans. */
export class MomentRun extends Model<MomentRunAttributes, MomentRunCreationAttributes> {
  [x: string]: any;
}

MomentRun.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    user_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: Users, key: "id" },
      onDelete: "CASCADE",
    },
    organization_id: { type: DataTypes.UUID, allowNull: false },
    status: { type: DataTypes.STRING(20), allowNull: false },
    credits_used: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    people_checked: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    moments_found: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    started_at: { type: DataTypes.DATE, allowNull: false },
    finished_at: { type: DataTypes.DATE, allowNull: true },
    trigger: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "scheduled" },
    started_by: { type: DataTypes.UUID, allowNull: true },
    reason: { type: DataTypes.STRING(30), allowNull: true },
    error: { type: DataTypes.TEXT, allowNull: true },
  },
  {
    sequelize: database,
    tableName: "MomentRuns",
    timestamps: true,
    indexes: [
      { name: "moment_runs_organization_started", fields: ["organization_id", "started_at"] },
      {
        name: "moment_runs_one_running_per_organization",
        unique: true,
        fields: ["organization_id"],
        where: { status: "running" },
      },
    ],
  }
);

export default MomentRun;
