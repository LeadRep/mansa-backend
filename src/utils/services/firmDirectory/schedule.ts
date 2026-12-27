import { spawn } from "child_process";
import os from "os";
import path from "path";
import logger from "../../../logger";

let running = false;

/**
 * Updates the firm directory in its own process, with little memory and the lowest
 * priority, so that the API keeps answering. FIRM_DIRECTORY_SYNC=off turns it off
 * here, for example when another machine runs "npm run firms:sync -- --due".
 */
export const runFirmDirectorySync = (): void => {
  if (running || process.env.FIRM_DIRECTORY_SYNC?.trim().toLowerCase() === "off") return;
  running = true;
  const script = path.resolve(__dirname, "../../../scripts/syncFirms.js");
  const child = spawn(process.execPath, ["--max-old-space-size=512", script, "--due"], { stdio: "inherit" });
  child.on("spawn", () => {
    try {
      os.setPriority(child.pid as number, os.constants.priority.PRIORITY_LOW);
    } catch (error) {
      logger.warn(error, "Firm directory update runs at normal priority");
    }
  });
  child.on("error", (error) => {
    running = false;
    logger.error(error, "Firm directory update could not start");
  });
  child.on("exit", (code) => {
    running = false;
    if (code !== 0) logger.error({ code }, "Firm directory update had errors. See npm run firms:sync -- --status");
  });
};
