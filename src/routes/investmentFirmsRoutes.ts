import express from "express";
import { getInvestmentFirms } from "../controllers/investmentFirmsControllers/getInvestmentFirms";
import { requireInvestmentFirm } from "../middlewares/requireInvestmentFirm";
import { userAuth } from "../middlewares/userAuth";

const investmentFirmsRoutes = express.Router();

investmentFirmsRoutes.get("/", userAuth, requireInvestmentFirm, getInvestmentFirms);

export default investmentFirmsRoutes;
