import { Op } from "sequelize";
import Invitations from "../models/Invitations";
import Organizations from "../models/Organizations";

export const INVITATION_DAYS = 14;

export const invitationExpiry = () => new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000);

/** The invitation behind a link, unless it was used, cancelled or has expired. */
export const findOpenInvitation = async (token: unknown) =>
  typeof token === "string" && token
    ? Invitations.findOne({
        where: { token, status: "pending", expiryAt: { [Op.gt]: new Date() } },
        include: [
          {
            model: Organizations,
            as: "organization",
            attributes: ["organization_id", "name", "website", "address", "country", "city", "plan", "subscriptionStartDate", "subscriptionEndDate", "defaultTargeting"],
          },
        ],
      })
    : null;
