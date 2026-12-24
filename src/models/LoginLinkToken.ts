import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";
import Users from "./Users";

export interface LoginLinkTokenAttributes {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}

type LoginLinkTokenCreationAttributes = Optional<LoginLinkTokenAttributes, "id">;

/** Single-use sign-in token sent by email. Only its SHA-256 hash is stored. */
export class LoginLinkToken extends Model<
  LoginLinkTokenAttributes,
  LoginLinkTokenCreationAttributes
> {
  [x: string]: any;
}

LoginLinkToken.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      field: "user_id",
      references: { model: Users, key: "id" },
      onDelete: "CASCADE",
    },
    tokenHash: {
      type: DataTypes.STRING(64),
      allowNull: false,
      unique: true,
      field: "token_hash",
    },
    expiresAt: {
      type: DataTypes.DATE,
      allowNull: false,
      field: "expires_at",
    },
  },
  {
    sequelize: database,
    tableName: "LoginLinkTokens",
    timestamps: true,
  }
);

export default LoginLinkToken;
