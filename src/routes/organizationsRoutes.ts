import express from "express";
import { userAuth } from "../middlewares/userAuth";
import { requireOrgRole } from "../middlewares/organizationAccess";
import { getOrganization } from "../controllers/organizationsControllers/getOrganization";
import { updateOrganization } from "../controllers/organizationsControllers/updateOrganization";
import {inviteUser} from "../controllers/organizationsControllers/inviteUser";
import { cancelInvitation, listInvitations } from "../controllers/organizationsControllers/organizationInvitations";
import { removeOrganizationMember } from "../controllers/organizationsControllers/removeOrganizationMember";
import { updateMemberRole } from "../controllers/organizationsControllers/updateMemberRole";

const organizationsRoutes = express.Router();

organizationsRoutes.get("/:organization_id", userAuth, requireOrgRole("member"), getOrganization);
organizationsRoutes.put("/:organization_id", userAuth, requireOrgRole("admin"), updateOrganization);
organizationsRoutes.post("/:organization_id/invite", userAuth, requireOrgRole("admin"), inviteUser);
organizationsRoutes.get("/:organization_id/invitations", userAuth, requireOrgRole("admin"), listInvitations);
organizationsRoutes.delete("/:organization_id/invitations/:invitation_id", userAuth, requireOrgRole("admin"), cancelInvitation);
organizationsRoutes.delete("/:organization_id/users/:user_id", userAuth, requireOrgRole("admin"), removeOrganizationMember);
organizationsRoutes.put("/:organization_id/users/:user_id/role", userAuth, requireOrgRole("admin"), updateMemberRole);

export default organizationsRoutes;