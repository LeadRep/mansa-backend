import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";

export interface FullenrichEnrichmentJobAttributes {
  id: string;
  user_id: string;
  organization_id: string;
  lead_ids: string[];
  enrichment_id: string;
  name: string;
  status: string;
  cost_credits: number | null;
  request_payload: Record<string, any> | null;
  result_payload: Record<string, any> | null;
  error_message: string | null;
  webhook_payload_hash: string | null;
  processed_lead_ids: string[];
  results_ingested_at: Date | null;
  last_result_poll_at: Date | null;
  release_requested_at: Date | null;
  release_request_id: string | null;
  release_lead_ids: string[];
  /** When FullEnrich first and last notified us about this job. */
  first_webhook_at: Date | null;
  last_webhook_at: Date | null;
  webhook_count: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type FullenrichEnrichmentJobCreationAttributes = Optional<
  FullenrichEnrichmentJobAttributes,
  | "id"
  | "cost_credits"
  | "request_payload"
  | "result_payload"
  | "error_message"
  | "webhook_payload_hash"
  | "processed_lead_ids"
  | "results_ingested_at"
  | "last_result_poll_at"
  | "release_requested_at"
  | "release_request_id"
  | "release_lead_ids"
  | "first_webhook_at"
  | "last_webhook_at"
  | "webhook_count"
>;

export class FullenrichEnrichmentJob extends Model<
  FullenrichEnrichmentJobAttributes,
  FullenrichEnrichmentJobCreationAttributes
> {
  [x: string]: any;
}

FullenrichEnrichmentJob.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
      unique: true,
    },
    user_id: { type: DataTypes.UUID, allowNull: false },
    organization_id: { type: DataTypes.UUID, allowNull: false },
    lead_ids: { type: DataTypes.ARRAY(DataTypes.STRING), allowNull: false, defaultValue: [] },
    enrichment_id: { type: DataTypes.STRING, allowNull: false, unique: true },
    name: { type: DataTypes.STRING(255), allowNull: false },
    status: { type: DataTypes.STRING(50), allowNull: false, defaultValue: "CREATED" },
    cost_credits: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
    request_payload: { type: DataTypes.JSON, allowNull: true, defaultValue: null },
    result_payload: { type: DataTypes.JSON, allowNull: true, defaultValue: null },
    error_message: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    webhook_payload_hash: { type: DataTypes.STRING, allowNull: true, defaultValue: null },
    processed_lead_ids: { type: DataTypes.ARRAY(DataTypes.STRING), allowNull: false, defaultValue: [] },
    results_ingested_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    last_result_poll_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    release_requested_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    release_request_id: { type: DataTypes.UUID, allowNull: true, defaultValue: null },
    release_lead_ids: { type: DataTypes.ARRAY(DataTypes.STRING), allowNull: false, defaultValue: [] },
    first_webhook_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    last_webhook_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    webhook_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  },
  {
    sequelize: database,
    tableName: "FullenrichEnrichmentJobs",
    timestamps: true,
  }
);

export default FullenrichEnrichmentJob;
