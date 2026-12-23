import express from "express";
import { userAuth } from "../middlewares/userAuth";
import {
  getFullenrichIndustries,
  getFullenrichFilterValues,
  getFullenrichCredits,
  searchFullenrichPeople,
  startFullenrichBulkEnrichment,
  getFullenrichEnrichment,
  getFullenrichJobsForLeads,
  getFullenrichJob,
  releaseFullenrichResults,
} from "../controllers/fullenrich/fullenrichController";

const fullenrichRoutes = express.Router();

fullenrichRoutes.get("/industries", getFullenrichIndustries);
fullenrichRoutes.get("/filter-values", getFullenrichFilterValues);
fullenrichRoutes.get("/credits", userAuth, getFullenrichCredits);
fullenrichRoutes.post("/search/people", userAuth, searchFullenrichPeople);
fullenrichRoutes.post("/enrich/bulk", userAuth, startFullenrichBulkEnrichment);
fullenrichRoutes.post("/jobs/release", userAuth, releaseFullenrichResults);
fullenrichRoutes.get("/enrich/:enrichmentId", userAuth, getFullenrichEnrichment);
fullenrichRoutes.get("/jobs", userAuth, getFullenrichJobsForLeads);
fullenrichRoutes.get("/jobs/:jobId", userAuth, getFullenrichJob);

export default fullenrichRoutes;
