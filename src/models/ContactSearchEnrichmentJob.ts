import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";

export type SearchContactInput = {
  id: string;
  first_name?: string;
  last_name?: string;
  company_name?: string;
  domain?: string;
  linkedin_url?: string;
};

export type SearchContactResult = {
  id: string;
  email: string | null;
  phone: string | null;
};

interface Attributes {
  id: string;
  user_id: string;
  request_id: string;
  scope: "user" | "admin";
  provider_id: string | null;
  status: string;
  inputs: SearchContactInput[];
  results: SearchContactResult[] | null;
  error_message: string | null;
  last_result_poll_at: Date | null;
}

export class ContactSearchEnrichmentJob extends Model<
  Attributes,
  Optional<Attributes, "provider_id" | "results" | "error_message" | "last_result_poll_at">
> {
  declare id: string;
  declare user_id: string;
  declare request_id: string;
  declare scope: "user" | "admin";
  declare provider_id: string | null;
  declare status: string;
  declare inputs: SearchContactInput[];
  declare results: SearchContactResult[] | null;
  declare error_message: string | null;
  declare last_result_poll_at: Date | null;
}

ContactSearchEnrichmentJob.init({
  id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
  user_id: { type: DataTypes.UUID, allowNull: false },
  request_id: { type: DataTypes.UUID, allowNull: false },
  scope: { type: DataTypes.STRING, allowNull: false },
  provider_id: { type: DataTypes.STRING, allowNull: true, unique: true },
  status: { type: DataTypes.STRING, allowNull: false },
  inputs: { type: DataTypes.JSONB, allowNull: false },
  results: { type: DataTypes.JSONB, allowNull: true },
  error_message: { type: DataTypes.TEXT, allowNull: true },
  last_result_poll_at: { type: DataTypes.DATE, allowNull: true },
}, {
  sequelize: database,
  tableName: "ContactSearchEnrichmentJobs",
  timestamps: true,
  indexes: [{
    unique: true,
    name: "contact_search_enrichment_user_request_unique",
    fields: ["user_id", "request_id"],
  }],
});

export default ContactSearchEnrichmentJob;
