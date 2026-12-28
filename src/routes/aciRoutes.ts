import express from "express";
import { userAuth } from "../middlewares/userAuth";
import { requireFeature } from "../middlewares/organizationAccess";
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
const requireInstitutionalLeads = requireFeature("institutional_leads", { openInTest: true });

aciRoutes.get("/leads", userAuth, requireInstitutionalLeads, getAciLeads);
aciRoutes.get("/quota", userAuth, requireInstitutionalLeads, getACIQuotas);
aciRoutes.post("/export", userAuth, requireInstitutionalLeads, exportLeads);
aciRoutes.post('/leads/:leadId/tickets', userAuth, requireInstitutionalLeads, createLeadTicket);
aciRoutes.get('/tickets', userAuth, requireInstitutionalLeads, listTickets);
aciRoutes.get('/leads/:leadId/tickets', userAuth, requireInstitutionalLeads, listTicketsForLead);
aciRoutes.post("/companies/exclusions", userAuth, requireInstitutionalLeads, excludeAciCompany);
aciRoutes.delete("/companies/exclusions/:companyId", userAuth, requireInstitutionalLeads, includeAciCompany);
aciRoutes.get("/companies/exclusions", userAuth, requireInstitutionalLeads, listExcludedAciCompanies);
aciRoutes.get("/companies/search", userAuth, requireInstitutionalLeads, searchAciCompanies);
export default aciRoutes;
