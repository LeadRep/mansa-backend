import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";

export interface FullenrichApiTraceAttributes {
  id: string;
  direction: "outbound" | "inbound";
  operation: string;
  method: string;
  endpoint: string;
  status_code: number | null;
  success: boolean;
  request_payload: Record<string, any> | null;
  response_payload: Record<string, any> | null;
  error_message: string | null;
  user_id: string | null;
  organization_id: string | null;
  leadgen_run_id: string | null;
  request_id: string | null;
}

export type FullenrichApiTraceCreationAttributes = Optional<
  FullenrichApiTraceAttributes,
  "id" | "status_code" | "request_payload" | "response_payload" | "error_message" | "user_id" | "organization_id" | "leadgen_run_id" | "request_id"
>;

export class FullenrichApiTrace extends Model<FullenrichApiTraceAttributes, FullenrichApiTraceCreationAttributes> {
  [x: string]: any;
}

FullenrichApiTrace.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, unique: true },
    direction: { type: DataTypes.STRING(20), allowNull: false },
    operation: { type: DataTypes.STRING(100), allowNull: false },
    method: { type: DataTypes.STRING(10), allowNull: false },
    endpoint: { type: DataTypes.STRING(500), allowNull: false },
    status_code: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
    success: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    request_payload: { type: DataTypes.JSON, allowNull: true, defaultValue: null },
    response_payload: { type: DataTypes.JSON, allowNull: true, defaultValue: null },
    error_message: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    user_id: { type: DataTypes.UUID, allowNull: true, defaultValue: null },
    organization_id: { type: DataTypes.UUID, allowNull: true, defaultValue: null },
    leadgen_run_id: { type: DataTypes.STRING(64), allowNull: true, defaultValue: null },
    request_id: { type: DataTypes.STRING(64), allowNull: true, defaultValue: null },
  },
  {
    sequelize: database,
    tableName: "FullenrichApiTraces",
    timestamps: true,
  }
);

export default FullenrichApiTrace;
