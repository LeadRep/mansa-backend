import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";
import Users from "./Users";

export const NEWS_TYPES = ["fund_launch", "fund_close", "mandate", "appointment"] as const;
export type NewsType = (typeof NEWS_TYPES)[number];

export interface FirmNewsAttributes {
  id: string;
  domain: string;
  type: NewsType;
  /** Copied word for word from the firm's page. */
  headline: string;
  published_on: string;
  source_url: string;
}

/** News from a firm's own website, shared by every user who watches that firm. */
export class FirmNews extends Model<FirmNewsAttributes, Optional<FirmNewsAttributes, "id">> {
  [x: string]: any;
}

FirmNews.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    domain: { type: DataTypes.STRING, allowNull: false },
    type: { type: DataTypes.STRING(20), allowNull: false },
    headline: { type: DataTypes.STRING(400), allowNull: false },
    published_on: { type: DataTypes.DATEONLY, allowNull: false },
    source_url: { type: DataTypes.TEXT, allowNull: false },
  },
  {
    sequelize: database,
    tableName: "FirmNews",
    timestamps: true,
    indexes: [
      { name: "firm_news_domain_date_headline_unique", unique: true, fields: ["domain", "published_on", "headline"] },
    ],
  }
);

export type NewsSourceStatus = "pending" | "ok" | "not_found" | "blocked" | "failed";

export interface FirmNewsSourceAttributes {
  domain: string;
  status: NewsSourceStatus;
  news_url: string | null;
  /** Lets an unchanged page skip the AI. */
  content_hash: string | null;
  error: string | null;
  checked_at: Date | null;
}

/** One row per firm, so a firm watched by several customers is read once. */
export class FirmNewsSource extends Model<
  FirmNewsSourceAttributes,
  Optional<FirmNewsSourceAttributes, "status" | "news_url" | "content_hash" | "error" | "checked_at">
> {
  [x: string]: any;
}

FirmNewsSource.init(
  {
    domain: { type: DataTypes.STRING, primaryKey: true },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "pending" },
    news_url: { type: DataTypes.TEXT, allowNull: true },
    content_hash: { type: DataTypes.STRING(64), allowNull: true },
    error: { type: DataTypes.TEXT, allowNull: true },
    checked_at: { type: DataTypes.DATE, allowNull: true },
  },
  { sequelize: database, tableName: "FirmNewsSources", timestamps: true }
);

export interface FirmNewsActionAttributes {
  user_id: string;
  news_id: string;
  status: "skipped" | "searched";
  people_found: number | null;
}

/** What one user did with a news item. */
export class FirmNewsAction extends Model<
  FirmNewsActionAttributes,
  Optional<FirmNewsActionAttributes, "people_found">
> {
  [x: string]: any;
}

FirmNewsAction.init(
  {
    user_id: { type: DataTypes.UUID, primaryKey: true, references: { model: Users, key: "id" }, onDelete: "CASCADE" },
    news_id: { type: DataTypes.UUID, primaryKey: true, references: { model: FirmNews, key: "id" }, onDelete: "CASCADE" },
    status: { type: DataTypes.STRING(20), allowNull: false },
    people_found: { type: DataTypes.INTEGER, allowNull: true },
  },
  { sequelize: database, tableName: "FirmNewsActions", timestamps: true }
);

export default FirmNews;
