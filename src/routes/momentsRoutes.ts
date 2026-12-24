import express from "express";
import { getMoments } from "../controllers/momentsControllers/getMoments";
import {
  approveMoment,
  draftMoment,
  restoreMoment,
  saveMomentDraft,
  skipMoment,
  updateMomentSettings,
} from "../controllers/momentsControllers/momentActions";
import { addMomentFirms, getMomentFirms, removeMomentFirm } from "../controllers/momentsControllers/momentFirms";
import { requireMomentsModule } from "../middlewares/requireMomentsModule";
import { userAuth } from "../middlewares/userAuth";

const momentsRoutes = express.Router();

momentsRoutes.use(userAuth, requireMomentsModule);
momentsRoutes.get("/", getMoments);
momentsRoutes.put("/settings", updateMomentSettings);
momentsRoutes.get("/firms", getMomentFirms);
momentsRoutes.post("/firms", addMomentFirms);
momentsRoutes.delete("/firms/:id", removeMomentFirm);
momentsRoutes.post("/:id/draft", draftMoment);
momentsRoutes.put("/:id/draft", saveMomentDraft);
momentsRoutes.post("/:id/approve", approveMoment);
momentsRoutes.post("/:id/skip", skipMoment);
momentsRoutes.post("/:id/restore", restoreMoment);

export default momentsRoutes;
