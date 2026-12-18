import { DataTypes, Model, Optional } from "sequelize";
import { database } from "../configs/database/database";

export interface UserLeadRevealAttributes {
  id: string;
  user_id: string;
  lead_id: string;
  revealed_at: Date;
}

export type UserLeadRevealCreationAttributes = Optional<
  UserLeadRevealAttributes,
  "id"
>;

export class UserLeadReveal extends Model<
  UserLeadRevealAttributes,
  UserLeadRevealCreationAttributes
> {
  [x: string]: any;
}

UserLeadReveal.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    user_id: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    lead_id: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    revealed_at: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    sequelize: database,
    tableName: "UserLeadReveals",
    timestamps: true,
    indexes: [
      {
        unique: true,
        fields: ["user_id", "lead_id"],
      },
    ],
  }
);

export default UserLeadReveal;
