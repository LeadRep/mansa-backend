import { DataTypes, Model } from "sequelize";
import { database } from "../configs/database/database";

const facts = () => ({
  name: { type: DataTypes.TEXT, allowNull: false },
  /** The name in lower case, without accents or punctuation. */
  name_key: { type: DataTypes.TEXT, allowNull: false },
  /** ISO 3166 two-letter code. */
  country: { type: DataTypes.STRING(2), allowNull: true },
  city: { type: DataTypes.TEXT, allowNull: true },
  address: { type: DataTypes.TEXT, allowNull: true },
  website: { type: DataTypes.TEXT, allowNull: true },
  domain: { type: DataTypes.STRING, allowNull: true },
  lei: { type: DataTypes.STRING(20), allowNull: true },
  /** Values of FIRM_TYPES in utils/services/firmDirectory/types. */
  types: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false, defaultValue: [] },
  /** False when the firm is only known from its activity code or an encyclopedia. */
  regulated: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  employees: { type: DataTypes.INTEGER, allowNull: true },
  aum_usd: { type: DataTypes.BIGINT, allowNull: true },
});

/** One legal entity. Its values are computed from its InvestmentFirmSource rows, so do not edit them here. */
export class InvestmentFirm extends Model {
  [x: string]: any;
}

InvestmentFirm.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    ...facts(),
    status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: "active" },
  },
  {
    sequelize: database,
    tableName: "InvestmentFirms",
    timestamps: true,
    indexes: [
      { name: "investment_firms_country_name", fields: ["country", "name_key"] },
      { name: "investment_firms_lei", fields: ["lei"] },
      { name: "investment_firms_domain", fields: ["domain"] },
      { name: "investment_firms_types", fields: ["types"], using: "GIN" },
    ],
  }
);

/** What one register says about a firm. ended_at is set once the register stops listing it. */
export class InvestmentFirmSource extends Model {
  [x: string]: any;
}

InvestmentFirmSource.init(
  {
    source: { type: DataTypes.STRING(40), primaryKey: true },
    source_id: { type: DataTypes.STRING, primaryKey: true },
    firm_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: InvestmentFirm, key: "id" },
      onDelete: "CASCADE",
    },
    ...facts(),
    /** When registers disagree, the lowest number wins. */
    priority: { type: DataTypes.INTEGER, allowNull: false },
    content_hash: { type: DataTypes.STRING(64), allowNull: false },
    first_seen_at: { type: DataTypes.DATE, allowNull: false },
    last_seen_at: { type: DataTypes.DATE, allowNull: false },
    ended_at: { type: DataTypes.DATE, allowNull: true },
  },
  {
    sequelize: database,
    tableName: "InvestmentFirmSources",
    timestamps: true,
    indexes: [{ name: "investment_firm_sources_firm", fields: ["firm_id"] }],
  }
);

/** One import of one register, kept to see what changed and what failed. */
export class InvestmentFirmSync extends Model {
  [x: string]: any;
}

InvestmentFirmSync.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    source: { type: DataTypes.STRING(40), allowNull: false },
    /** running, done or failed */
    status: { type: DataTypes.STRING(10), allowNull: false },
    records: { type: DataTypes.INTEGER, allowNull: true },
    added: { type: DataTypes.INTEGER, allowNull: true },
    changed: { type: DataTypes.INTEGER, allowNull: true },
    ended: { type: DataTypes.INTEGER, allowNull: true },
    error: { type: DataTypes.TEXT, allowNull: true },
    started_at: { type: DataTypes.DATE, allowNull: false },
    finished_at: { type: DataTypes.DATE, allowNull: true },
  },
  {
    sequelize: database,
    tableName: "InvestmentFirmSyncs",
    timestamps: true,
    indexes: [{ name: "investment_firm_syncs_source_started", fields: ["source", "started_at"] }],
  }
);
