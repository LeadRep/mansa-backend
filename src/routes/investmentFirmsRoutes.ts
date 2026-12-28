import express from "express";
import { getInvestmentFirms } from "../controllers/investmentFirmsControllers/getInvestmentFirms";
import { requireFeature } from "../middlewares/organizationAccess";
import { userAuth } from "../middlewares/userAuth";

const investmentFirmsRoutes = express.Router();

investmentFirmsRoutes.get("/", userAuth, requireFeature("investment_firms"), getInvestmentFirms);

export default investmentFirmsRoutes;
