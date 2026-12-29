import express, { Request, Response } from "express";
import dotenv from "dotenv";
import { HttpError } from "http-errors";
import cookieParser from "cookie-parser";
import cors from "cors";
import { database } from "./configs/database/database";
import { json, urlencoded } from "body-parser";
import cron from "node-cron";
import { runFirmDirectorySync } from "./utils/services/firmDirectory/schedule";
import http from "http";
import {
  pinoHttpMiddleware,
  httpLoggingMiddleware,
} from "./middlewares/httpLoggingMiddleware";
import path from "path";
import { attachRequestContext } from "./middlewares/requestId";
// import * as glob from "glob";
// import serveFavicon from "serve-favicon";
import indexRoutes from "./routes/indexRoutes";
import { healthCheck } from "./controllers/healthCheck";
import { newUserSequence } from "./utils/services/newUserSequence";
import pinoLogger from "./logger";
import { initSocket } from "./utils/socket";
import {customerPreferenceAllowanceRefresh} from "./utils/services/customerPreferenceAllowanceRefresh";
import { runScheduledMomentScans } from "./utils/services/moments/scanMoments";
import { runWeeklyFirmNews } from "./utils/services/moments/firmNews";
import { runWeeklyBriefs } from "./utils/services/moments/weeklyBrief";
import { fullenrichWebhook } from "./controllers/fullenrich/fullenrichController";
import { stripeWebhook } from "./controllers/paymentControllers/stripeWebhook";
dotenv.config();

const app = express();
const server = http.createServer(app);
const port = process.env.APP_PORT || 3000;
app.post(
  "/v1/fullenrich/webhook",
  express.raw({ type: "application/json", limit: "2mb" }),
  fullenrichWebhook
);
app.post("/v1/stripe/webhook", express.raw({ type: "application/json", limit: "2mb" }), stripeWebhook);
app.use(json());
app.use(urlencoded({ extended: true }));
const allowedOrigins: string[] = [];
if (process.env.APP_DOMAIN) {
  allowedOrigins.push(process.env.APP_DOMAIN);
}
if (process.env.APP_ALT_DOMAINS) {
  allowedOrigins.push(
    ...process.env.APP_ALT_DOMAINS.split(",").map((origin) => origin.trim())
  );
}
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error("Not allowed by CORS"));
      }
    },
    credentials: true,
  })
);
app.use(pinoHttpMiddleware);
app.use(attachRequestContext);
app.use(cookieParser());
const uploadsRoot = path.resolve(process.cwd(), "uploads");
app.use("/uploads", express.static(uploadsRoot));
app.use("/v1/uploads", express.static(uploadsRoot));
app.get("/", (request: Request, response: Response) => {
  response.redirect("/v1");
});
app.use("/v1", indexRoutes);
app.get("/health-check", healthCheck);

initSocket(server, allowedOrigins);
database
  .sync({})
  .then(() => {
      pinoLogger.info("Database is connected");
  })
  .catch((err: HttpError) => {
      pinoLogger.error(err);
  });

// Schedule to run every day at 7 AM
cron.schedule(
  "0 7 * * *",
  async () => {
      pinoLogger.info("Running scheduled job at 7 AM...");
    try {
      await newUserSequence();
        pinoLogger.info("Scheduled job completed successfully");
    } catch (error) {
        pinoLogger.error(error, "Error in scheduled job:");
    }
  },
  {
    timezone: "America/New_York", // Set your timezone
  }
);

//schedule customerPreferenceAllowanceRefresh every day with a 1 minute delay
cron.schedule('1 0 * * *', async () => {
  pinoLogger.info('Running customer preference allowance refresh...');
  try {
    await customerPreferenceAllowanceRefresh();
    pinoLogger.info('Customer preference allowance refresh completed successfully');
  } catch (error) {
    pinoLogger.error(error, 'Error in customer preference allowance refresh:');
  }
}, {
  timezone: 'America/New_York'
});

// Weekly news check for watched firms. It uses no FullEnrich credits
cron.schedule('0 3 * * 1', async () => {
  try {
    await runWeeklyFirmNews();
  } catch (error) {
    pinoLogger.error(error, 'Error in weekly firm news check:');
  }
}, {
  timezone: 'Europe/Berlin'
});

// Weekly job-move scan, only for organizations with the Moments module on
cron.schedule('0 5 * * 1', async () => {
  try {
    await runScheduledMomentScans();
  } catch (error) {
    pinoLogger.error(error, 'Error in weekly Moments scan:');
  }
}, {
  timezone: 'Europe/Berlin'
});

// Weekly email about the moves found by the scan above
cron.schedule('0 8 * * 1', async () => {
  try {
    await runWeeklyBriefs();
  } catch (error) {
    pinoLogger.error(error, 'Error in weekly Moments briefs:');
  }
}, {
  timezone: 'Europe/Berlin'
});

// Weekly update of the investment firm directory, in a separate process. It uses no FullEnrich credits
cron.schedule('0 2 * * 0', runFirmDirectorySync, {
  timezone: 'Europe/Berlin'
});
server.listen(port, () => {
    pinoLogger.info(`App running at port ${port}`);
});

app.use(httpLoggingMiddleware);

export default app;
