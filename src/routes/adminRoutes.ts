import express from "express";
import { updateOrganizationFeature } from "../controllers/adminControllers/organizations";
import { adminAuth } from "../middlewares/adminAuth";
import { adminBootstrap } from "../middlewares/adminBootstrap";
import {
  getAllUsers,
  getUserDetails,
  updateUser,
  updateCustomerPref,
  createAdmin,
} from "../controllers/adminControllers/users";
import { listEnrichmentJobs } from "../controllers/adminControllers/enrichmentJobs";
import { listNewsRuns, startNewsRun } from "../controllers/adminControllers/newsRuns";
import { getMomentScanInfo, listMomentRuns, startMomentRun } from "../controllers/adminControllers/momentRuns";
import { getGeneralLeads } from "../controllers/adminControllers/leads";
import { generateLeadsAdmin } from "../controllers/adminControllers/generateLeads";
import { startAdminSearchContactEnrichment, getAdminSearchContactEnrichment } from "../controllers/fullenrich/searchContactEnrichment";
import { adminInviteUser } from "../controllers/adminControllers/adminInviteUser";
import { cancelOnboarding, listOnboardings, resendOnboarding, startOnboarding } from "../controllers/adminControllers/onboardings";
import { getCompanies } from "../controllers/adminControllers/companies";
import {
  getMrr,
  getArr,
  getUserMetrics,
  getSubscribedUsers,
  getGeo,
  getActiveUsersByOrg,
} from "../controllers/adminControllers/analytics";
import {
  getOrganizationQuotas,
  getOrganizationQuotaDetails,
  updateOrganizationQuota,
  resetOrganizationQuota,
  bulkUpdateQuotas,
} from "../controllers/adminControllers/quotaControllers";
import path from "path";
import fs from "fs";
import multer, { FileFilterCallback } from "multer";
import { Request } from "express";
import {
  createBlogPost,
  deleteBlogPost,
  listBlogPostsAdmin,
  updateBlogPost,
  uploadBlogImage,
  getBlogPostAdmin,
} from "../controllers/blogControllers/adminBlogs";

const adminRoutes = express.Router();
const uploadTempDir = path.join(__dirname, "../../uploads/tmp");
if (!fs.existsSync(uploadTempDir)) {
  fs.mkdirSync(uploadTempDir, { recursive: true });
}

const upload = multer({
  dest: uploadTempDir,
  fileFilter: (
    _req: Request,
    file: Express.Multer.File,
    cb: FileFilterCallback,
  ) => {
    if (!file.mimetype.startsWith("image/")) {
      return cb(new Error("Only image uploads are allowed"));
    }
    return cb(null, true);
  },
  limits: { fileSize: 5 * 1024 * 1024 },
});

// Bootstrap admin route: only allows creation if no admins exist
// After first admin is created, this endpoint is locked
adminRoutes.post("/create", adminBootstrap, createAdmin);

// Apply adminAuth middleware to all admin routes
adminRoutes.use(adminAuth);

// User Routes
adminRoutes.get("/users", getAllUsers);
adminRoutes.get("/users/:id", getUserDetails);
adminRoutes.put("/users/:id", updateUser);
adminRoutes.put("/users/:userId/preferences", updateCustomerPref);
adminRoutes.put("/organizations/:organizationId/features/:feature", updateOrganizationFeature);

// Customer onboarding
adminRoutes.get("/onboardings", listOnboardings);
adminRoutes.post("/onboardings", startOnboarding);
adminRoutes.post("/onboardings/:id/resend", resendOnboarding);
adminRoutes.delete("/onboardings/:id", cancelOnboarding);

// FullEnrich lead enrichment
adminRoutes.get("/enrichment/jobs", listEnrichmentJobs);

// Moments scans
adminRoutes.get("/moments/runs", listMomentRuns);
adminRoutes.post("/moments/runs", startMomentRun);
adminRoutes.get("/moments/users/:userId", getMomentScanInfo);

// Fund news checks
adminRoutes.get("/news/runs", listNewsRuns);
adminRoutes.post("/news/runs", startNewsRun);

// Leads Routes
adminRoutes.post("/leads/search", generateLeadsAdmin);
adminRoutes.post("/contact-search/enrich", startAdminSearchContactEnrichment);
adminRoutes.get("/contact-search/enrich/:jobId", getAdminSearchContactEnrichment);
adminRoutes.get("/leads", getGeneralLeads);

// Companies Routes
adminRoutes.get("/companies", getCompanies);

// Analytics Routes
adminRoutes.get("/analytics/mrr", getMrr);
adminRoutes.get("/analytics/arr", getArr);
adminRoutes.get("/analytics/users", getUserMetrics);
adminRoutes.get("/analytics/subscribed", getSubscribedUsers);
adminRoutes.get("/analytics/geo", getGeo);
adminRoutes.get("/analytics/active", getActiveUsersByOrg);

// Blog Routes
adminRoutes.get("/blogs", listBlogPostsAdmin);
adminRoutes.get("/blogs/:id", getBlogPostAdmin);
adminRoutes.post("/blogs", createBlogPost);
adminRoutes.put("/blogs/:id", updateBlogPost);
adminRoutes.delete("/blogs/:id", deleteBlogPost);
adminRoutes.post("/blogs/uploads", upload.single("image"), uploadBlogImage);
adminRoutes.post("/invite-user", adminInviteUser);

import {
  listKnowledgeSources,
  uploadDocument,
  createTextSource,
  toggleKnowledgeSource,
  deleteKnowledgeSource,
  reindexKnowledgeSource,
  getBotConfig,
  updateBotConfig,
  uploadBotAvatar,
  testRAGQuery,
  getVisitorConversations,
  getUnresolvedQuestions,
  resolveUnresolvedQuestion,
  dismissUnresolvedQuestion,
} from "../controllers/adminControllers/knowledgeBaseController";

const docUpload = multer({
  dest: uploadTempDir,
  limits: { fileSize: 25 * 1024 * 1024 },
});

// Knowledge Base & AI Chatbot Management Routes
adminRoutes.get("/knowledge", listKnowledgeSources);
adminRoutes.post("/knowledge/upload", docUpload.single("file"), uploadDocument);
adminRoutes.post("/knowledge/text", createTextSource);
adminRoutes.patch("/knowledge/:id/toggle", toggleKnowledgeSource);
adminRoutes.delete("/knowledge/:id", deleteKnowledgeSource);
adminRoutes.post("/knowledge/:id/reindex", reindexKnowledgeSource);
adminRoutes.get("/bot-config", getBotConfig);
adminRoutes.put("/bot-config", updateBotConfig);
adminRoutes.post("/bot-config/avatar", upload.single("avatar"), uploadBotAvatar);
adminRoutes.post("/knowledge/test-query", testRAGQuery);
adminRoutes.get("/knowledge/conversations", getVisitorConversations);
adminRoutes.get("/knowledge-gaps", getUnresolvedQuestions);
adminRoutes.post("/knowledge-gaps/:id/resolve", resolveUnresolvedQuestion);
adminRoutes.delete("/knowledge-gaps/:id", dismissUnresolvedQuestion);

// Quota Management Routes
adminRoutes.get("/quotas", getOrganizationQuotas);
adminRoutes.get("/quotas/:organizationId", getOrganizationQuotaDetails);
adminRoutes.put("/quotas/:organizationId", updateOrganizationQuota);
adminRoutes.post("/quotas/:organizationId/reset", resetOrganizationQuota);
adminRoutes.post("/quotas/bulk-update", bulkUpdateQuotas);

export default adminRoutes;
