import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";
import Users from "./Users";

/** "news" is a person found because of news about their firm, not a job move. */
export type MomentType = "new_company" | "new_role" | "news";
export type MomentStatus = "new" | "approved" | "skipped";
export const SKIP_REASONS = ["wrong_role", "wrong_company", "already_know", "not_now", "wrong_data"] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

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
  /** The start of the job or, for "news", the date of the news. */
  started_on: string;
  news_id: string | null;
  source: string;
  status: MomentStatus;
  draft_subject: string | null;
  draft_body: string | null;
  skip_reason: SkipReason | null;
  acted_at: Date | null;
}

type MomentCreationAttributes = Optional<
  MomentAttributes,
  "id" | "news_id" | "status" | "draft_subject" | "draft_body" | "skip_reason" | "acted_at"
>;

/** A dated job move, kept separately from Leads, which are deleted when added to a deal. */
export class Moment extends Model<MomentAttributes, MomentCreationAttributes> {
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
    news_id: { type: DataTypes.UUID, allowNull: true },
    source: { type: DataTypes.STRING(20), allowNull: false },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "new" },
    draft_subject: { type: DataTypes.TEXT, allowNull: true },
    draft_body: { type: DataTypes.TEXT, allowNull: true },
    skip_reason: { type: DataTypes.STRING(30), allowNull: true },
    acted_at: { type: DataTypes.DATE, allowNull: true },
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
