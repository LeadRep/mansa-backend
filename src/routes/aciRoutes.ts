import express from "express";
import { userAuth } from "../middlewares/userAuth";
import { requireImModule } from "../middlewares/requireImModule";
import { getACIQuotas } from "../controllers/aciControllers/getACIQuotas";
import { getAciLeads } from "../controllers/aciControllers/getAciLeads";
import {exportLeads} from "../controllers/aciControllers/exportLeads";
import { createLeadTicket, listTickets, listTicketsForLead } from '../controllers/aciControllers/leadTicketsController';
import {
	excludeAciCompany,
	includeAciCompany,
	searchAciCompanies,
	listExcludedAciCompanies,
} from "../controllers/aciControllers/companyExclusionsController";

const aciRoutes = express.Router();

aciRoutes.get("/leads", userAuth, requireImModule, getAciLeads);
aciRoutes.get("/quota", userAuth, requireImModule, getACIQuotas);
aciRoutes.post("/export", userAuth, requireImModule, exportLeads);
aciRoutes.post('/leads/:leadId/tickets', userAuth, requireImModule, createLeadTicket);
aciRoutes.get('/tickets', userAuth, requireImModule, listTickets);
aciRoutes.get('/leads/:leadId/tickets', userAuth, requireImModule, listTicketsForLead);
aciRoutes.post("/companies/exclusions", userAuth, requireImModule, excludeAciCompany);
aciRoutes.delete("/companies/exclusions/:companyId", userAuth, requireImModule, includeAciCompany);
aciRoutes.get("/companies/exclusions", userAuth, requireImModule, listExcludedAciCompanies);
aciRoutes.get("/companies/search", userAuth, requireImModule, searchAciCompanies);
export default aciRoutes;
