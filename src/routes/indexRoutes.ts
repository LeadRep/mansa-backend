import express from "express";
import aiRoutes from "./aiRoutes";
import usersRoutes from "./usersRoutes";
import { index } from "../controllers";
import { adminAuth } from "../middlewares/adminAuth";

import contactsRoutes from "./contactsRoutes";
import organizationsRoutes from "./organizationsRoutes";
import aciRoutes from "./aciRoutes";
import scraperRoutes from "./scraperRoutes";
import adminRoutes from "./adminRoutes";
import { deleteCompanies } from "../controllers/scripts/deleteCompanies";
import { generateLeads } from "../controllers/scripts/generateLeads";
import { classifyACILeadSegments } from "../controllers/scripts/classifyACILeadSegments";
import { generateCSVLeads } from "../controllers/scripts/generateCSVLeads";
import sharedRoutes from "./sharedRoutes";
import blogRoutes from "./blogRoutes";
import invitationsRoutes from "./invitationsRoutes";
import fullenrichRoutes from "./fullenrichRoutes";
import momentsRoutes from "./momentsRoutes";
import investmentFirmsRoutes from "./investmentFirmsRoutes";

const indexRoutes = express.Router();
indexRoutes.get("/", index);
indexRoutes.use("/ai", aiRoutes);
indexRoutes.use("/users", usersRoutes);
indexRoutes.use("/contacts", contactsRoutes);
indexRoutes.use("/aci", aciRoutes);
indexRoutes.use("/scraper", scraperRoutes);
indexRoutes.use("/organizations", organizationsRoutes);
indexRoutes.use("/admin", adminRoutes);
indexRoutes.use("/shared", sharedRoutes);
indexRoutes.use("/blogs", blogRoutes);
indexRoutes.use("/invitations", invitationsRoutes);
indexRoutes.use("/fullenrich", fullenrichRoutes);
indexRoutes.use("/moments", momentsRoutes);
indexRoutes.use("/investment-firms", investmentFirmsRoutes);

// SECURITY: Admin-only utility endpoints
indexRoutes.get("/delete-companies", adminAuth, deleteCompanies);
indexRoutes.get("/generate-leads/:page/:endPage", adminAuth, generateLeads);
indexRoutes.get("/classify-aci-leads/:limit", adminAuth, classifyACILeadSegments);

export default indexRoutes;

