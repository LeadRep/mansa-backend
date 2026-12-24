/**
 * Runs one Moments scan now. Uses real FullEnrich credits, within the monthly cap.
 *   npm run moments:scan -- --userId=<uuid> [--maxPeople=50]
 */
import dotenv from "dotenv";
import { database } from "../configs/database/database";
import logger from "../logger";
import { scanMomentsForUser } from "../utils/services/moments/scanMoments";
import { getNumberArg, getStringArg, parseCliArgs } from "./apolloRefresh/utils";

dotenv.config();

const main = async () => {
  const args = parseCliArgs(process.argv.slice(2));
  const userId = getStringArg(args, "userId", "");
  const maxPeople = getNumberArg(args, "maxPeople", 50);
  if (!userId) throw new Error("--userId is required");
  if (!Number.isInteger(maxPeople) || maxPeople < 1 || maxPeople > 100) {
    throw new Error("--maxPeople must be a whole number from 1 to 100");
  }
  const outcome = await scanMomentsForUser(userId, maxPeople, { trigger: "script" });
  logger.info(outcome, "Moments scan result");
  if (outcome.status === "failed") process.exitCode = 1;
};

main()
  .catch((error) => {
    logger.error(error, "Moments scan could not run");
    process.exitCode = 1;
  })
  .finally(() => database.close());
