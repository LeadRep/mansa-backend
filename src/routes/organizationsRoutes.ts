import express from "express";
import { userAuth } from "../middlewares/userAuth";
import { requireOrgRole } from "../middlewares/organizationAccess";
import { getOrganization } from "../controllers/organizationsControllers/getOrganization";
import { updateOrganization } from "../controllers/organizationsControllers/updateOrganization";
import {inviteUser} from "../controllers/organizationsControllers/inviteUser";
import { updateMemberRole } from "../controllers/organizationsControllers/updateMemberRole";

const organizationsRoutes = express.Router();

organizationsRoutes.get("/:organization_id", userAuth, requireOrgRole("member"), getOrganization);
organizationsRoutes.put("/:organization_id", userAuth, requireOrgRole("admin"), updateOrganization);
organizationsRoutes.post("/:organization_id/invite", userAuth, requireOrgRole("admin"), inviteUser);
organizationsRoutes.put("/:organization_id/users/:user_id/role", userAuth, requireOrgRole("admin"), updateMemberRole);

export default organizationsRoutes;