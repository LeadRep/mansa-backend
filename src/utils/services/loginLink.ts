import crypto from "crypto";
import { Op } from "sequelize";
import LoginLinkToken from "../../models/LoginLinkToken";
import logger from "../../logger";

// Matches the 48-hour offer in the onboarding emails.
const LOGIN_LINK_EXPIRY_MS = 48 * 60 * 60 * 1000;

const hashToken = (token: string) =>
  crypto.createHash("sha256").update(token).digest("hex");

/**
 * Builds the upgrade link for onboarding emails. The token goes in the URL
 * fragment so it is not sent to web servers or recorded in page-view paths.
 * Falls back to the sign-in page if a token cannot be stored.
 */
export const createLoginLink = async (userId: string): Promise<string> => {
  const appDomain = process.env.APP_DOMAIN || "";
  try {
    const token = crypto.randomBytes(32).toString("hex");
    await LoginLinkToken.destroy({
      where: { userId, expiresAt: { [Op.lte]: new Date() } },
    });
    await LoginLinkToken.create({
      userId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + LOGIN_LINK_EXPIRY_MS),
    });
    return `${appDomain}/user-sequence#${token}`;
  } catch (error) {
    logger.error(error, "Failed to create login link");
    return `${appDomain}/signin`;
  }
};

/** Returns the token's user ID once; later or concurrent attempts get null. */
export const consumeLoginToken = async (
  token: unknown
): Promise<string | null> => {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;

  const record = await LoginLinkToken.findOne({
    where: { tokenHash: hashToken(token), expiresAt: { [Op.gt]: new Date() } },
  });
  if (!record) return null;

  // The delete decides the winner if the same link is submitted twice at once.
  const deleted = await LoginLinkToken.destroy({ where: { id: record.id } });
  return deleted === 1 ? record.userId : null;
};
