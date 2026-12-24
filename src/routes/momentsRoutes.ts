import express from "express";
import { getMoments } from "../controllers/momentsControllers/getMoments";
import { requireMomentsModule } from "../middlewares/requireMomentsModule";
import { userAuth } from "../middlewares/userAuth";

const momentsRoutes = express.Router();

momentsRoutes.get("/", userAuth, requireMomentsModule, getMoments);

export default momentsRoutes;
