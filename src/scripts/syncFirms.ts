/**
 * Updates the directory of investment firms from public registers. Uses no FullEnrich credits.
 *   npm run firms:sync -- --all            every register
 *   npm run firms:sync -- --due            those due this week (used by the weekly job)
 *   npm run firms:sync -- --source=ch_finma [--file=list.xlsx] [--force]
 *   npm run firms:sync -- --custom=sg_mas --file=firms.csv [--regulated]
 *   npm run firms:sync -- --status
 */
import dotenv from "dotenv";
import { QueryTypes } from "sequelize";
import { database } from "../configs/database/database";
import logger from "../logger";
import { csvSource } from "../utils/services/firmDirectory/sources/global";
import { FIRM_SOURCES } from "../utils/services/firmDirectory/sources";
import { isDue, syncSource } from "../utils/services/firmDirectory/sync";
import type { FirmSource } from "../utils/services/firmDirectory/types";
import { getBooleanArg, getStringArg, parseCliArgs } from "./apolloRefresh/utils";

dotenv.config();

const showStatus = async () => {
  const last = await database.query(
    `SELECT DISTINCT ON (source) source, status, records, added, changed, ended, error, started_at
     FROM "InvestmentFirmSyncs" ORDER BY source, started_at DESC`, { type: QueryTypes.SELECT });
  const [total] = await database.query(
    `SELECT COUNT(*) AS firms, COUNT(*) FILTER (WHERE status = 'active') AS active,
       COUNT(DISTINCT country) AS countries, COUNT(domain) AS with_website FROM "InvestmentFirms"`, { type: QueryTypes.SELECT });
  console.table(last);
  console.table([total]);
};

const chooseSources = (args: ReturnType<typeof parseCliArgs>): FirmSource[] => {
  const custom = getStringArg(args, "custom");
  if (custom) {
    if (!/^[a-z0-9_]{2,40}$/.test(custom) || FIRM_SOURCES.some((source) => source.key === custom)) {
      throw new Error("--custom must be a new name in lower case, such as sg_mas");
    }
    return [csvSource(custom, getBooleanArg(args, "regulated"))];
  }
  const key = getStringArg(args, "source");
  if (key) {
    const source = FIRM_SOURCES.find((item) => item.key === key);
    if (!source) throw new Error(`Unknown source. Use one of: ${FIRM_SOURCES.map((item) => item.key).join(", ")}`);
    return [source];
  }
  if (getBooleanArg(args, "all")) return FIRM_SOURCES;
  if (getBooleanArg(args, "due")) return FIRM_SOURCES.filter((source) => isDue(source, new Date()));
  throw new Error("Use --all, --due, --source=<key>, --custom=<key> or --status");
};

const main = async () => {
  const args = parseCliArgs(process.argv.slice(2));
  if (getBooleanArg(args, "status")) return showStatus();
  const file = getStringArg(args, "file") || undefined;
  const sources = chooseSources(args);
  if (file && sources.length !== 1) throw new Error("--file needs a single source");
  for (const source of sources) {
    try {
      logger.info({ source: source.key, ...(await syncSource(source, { file, force: getBooleanArg(args, "force") })) }, "Firm register imported");
    } catch (error) {
      // One register that is down must not stop the others.
      logger.error({ source: source.key, error: (error as Error).message }, "Firm register could not be imported");
      process.exitCode = 1;
    }
  }
};

main()
  .catch((error) => {
    logger.error(error, "Firm directory update could not run");
    process.exitCode = 1;
  })
  .finally(() => database.close());
