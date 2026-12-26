import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";
import type { NewsSourceStatus } from "./FirmNews";

export type FirmNewsRunStatus = "running" | Exclude<NewsSourceStatus, "pending">;
export type FirmNewsRunTrigger = "scheduled" | "watchlist" | "admin";

export interface FirmNewsRunAttributes {
  id: string;
  domain: string;
  trigger: FirmNewsRunTrigger;
  /** The admin who started it, if any. */
  started_by: string | null;
  status: FirmNewsRunStatus;
  news_url: string | null;
  /** False when the page was the same as last time, so the AI did not run. */
  page_changed: boolean | null;
  news_found: number;
  news_added: number;
  error: string | null;
  started_at: Date;
  finished_at: Date | null;
}

type Creation = Optional<
  FirmNewsRunAttributes,
  "id" | "started_by" | "news_url" | "page_changed" | "news_found" | "news_added" | "error" | "finished_at"
>;

/** One check of one firm's website, kept for the admin panel. */
export class FirmNewsRun extends Model<FirmNewsRunAttributes, Creation> {
  [x: string]: any;
}

FirmNewsRun.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    domain: { type: DataTypes.STRING, allowNull: false },
    trigger: { type: DataTypes.STRING(20), allowNull: false },
    started_by: { type: DataTypes.UUID, allowNull: true },
    status: { type: DataTypes.STRING(20), allowNull: false },
    news_url: { type: DataTypes.TEXT, allowNull: true },
    page_changed: { type: DataTypes.BOOLEAN, allowNull: true },
    news_found: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    news_added: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    error: { type: DataTypes.TEXT, allowNull: true },
    started_at: { type: DataTypes.DATE, allowNull: false },
    finished_at: { type: DataTypes.DATE, allowNull: true },
  },
  {
    sequelize: database,
    tableName: "FirmNewsRuns",
    timestamps: true,
    indexes: [{ name: "firm_news_runs_started", fields: ["started_at"] }],
  }
);

export default FirmNewsRun;
