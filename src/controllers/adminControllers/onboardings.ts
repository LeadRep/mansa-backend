import { Request, Response } from "express";
import { Op } from "sequelize";
import { v4 } from "uuid";
import { database } from "../../configs/database/database";
import logger from "../../logger";
import Invitations from "../../models/Invitations";
import OrganizationFeature from "../../models/OrganizationFeature";
import Organizations from "../../models/Organizations";
import Users from "../../models/Users";
import { FullenrichFilterValidationError, getFullenrichSearchFilters } from "../../utils/fullenrichSearchFilters";
import sendResponse from "../../utils/http/sendResponse";
import { Feature, FEATURES, isFeature } from "../../utils/organizationFeatures";
import { canJoinByInvitation } from "../../utils/organizationMembership";
import { INVITATION_REFUSALS, sendInvitation } from "../organizationsControllers/inviteUser";

/**
 * An onboarding starts with the invitation of an organization's first owner.
 * Nothing else creates invitations with this role.
 */
const ONBOARDING = { role: "owner" };
const PAGE_SIZE = 20;
/** The same allowance as someone who signs up by themselves. */
const INITIAL_ALLOWANCE = 10;
const MAX_COLLEAGUES = 20;
const COLLEAGUE_ROLES = ["member", "admin"];
const LANGUAGES = ["en", "fr"];

/** The features that search with the ICP. Without them the organization has no use for one. */
const ICP_FEATURES: Feature[] = ["fullenrich", "moments"];

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

type Colleague = { email: string; role: string };

/** The colleagues in the request, or why they can't be invited. */
const readColleagues = (value: unknown, ownerEmail: string): Colleague[] | string => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(isRecord)) return "colleagues must be a list";
  if (value.length > MAX_COLLEAGUES) return `You can invite up to ${MAX_COLLEAGUES} colleagues at once`;
  const colleagues: Colleague[] = [];
  for (const entry of value) {
    const email = text(entry.email).toLowerCase();
    const role = text(entry.role);
    if (!isEmail(email)) return `"${email}" is not a valid email`;
    if (!COLLEAGUE_ROLES.includes(role)) return "Colleagues must be a member or an admin";
    if (email === ownerEmail || colleagues.some((other) => other.email === email)) return `${email} is listed twice`;
    colleagues.push({ email, role });
  }
  return colleagues;
};

/** Sends the invitation. The organization is kept when the email fails, so it can be sent again. */
const send = async (options: Parameters<typeof sendInvitation>[0]) => {
  try {
    return { refused: await sendInvitation(options), emailSent: true };
  } catch (error) {
    const saved = await Invitations.findOne({
      where: { organization_id: options.organization.organization_id, email: options.email, status: "pending" },
    });
    if (!saved) throw error;
    logger.error(error, "Onboarding invitation email failed:");
    return { refused: null, emailSent: false };
  }
};

export const startOnboarding = async (request: Request, response: Response) => {
  try {
    const body = request.body ?? {};
    const name = text(body.companyName);
    const firstName = text(body.firstName);
    const lastName = text(body.lastName);
    const email = text(body.email).toLowerCase();
    const language = body.language ?? "en";
    const enabled: unknown = body.features;

    if (!name || !firstName || !lastName) {
      return sendResponse(response, 400, "Company name, first name and last name are required");
    }
    if (!isEmail(email)) {
      return sendResponse(response, 400, "A valid email is required");
    }
    if (!LANGUAGES.includes(language)) {
      return sendResponse(response, 400, "Language must be en or fr");
    }
    if (!Array.isArray(enabled) || !enabled.every(isFeature)) {
      return sendResponse(response, 400, "features must be a list of known features");
    }
    const { ICP = {}, BP = {} } = body;
    if (!isRecord(ICP) || !isRecord(BP)) {
      return sendResponse(response, 400, "ICP and BP must be objects");
    }
    getFullenrichSearchFilters(ICP, BP);
    const colleagues = readColleagues(body.colleagues, email);
    if (typeof colleagues === "string") return sendResponse(response, 400, colleagues);

    // Checked before anything is created, so a refusal leaves no empty organization behind.
    const account = await Users.findOne({ where: { email } });
    if (account && !(await canJoinByInvitation(account))) {
      return sendResponse(response, 409, "This person already has an account that can't be moved to a new organization");
    }
    if (await Invitations.findOne({ where: { ...ONBOARDING, email, status: "pending" } })) {
      return sendResponse(response, 409, "This person is already being onboarded. Resend or cancel that invitation");
    }

    const usesIcp = ICP_FEATURES.some((feature) => enabled.includes(feature));
    const hasIcp = Object.keys(ICP).length > 0 || Object.keys(BP).length > 0;
    const organization = await database.transaction(async (transaction) => {
      const created = await Organizations.create(
        {
          organization_id: v4(),
          name,
          website: text(body.website) || undefined,
          plan: "free",
          defaultTargeting: usesIcp && hasIcp ? { ICP, BP } : null,
        },
        { transaction }
      );
      await OrganizationFeature.bulkCreate(
        (Object.keys(FEATURES) as Feature[]).map((feature) => ({
          organization_id: created.organization_id,
          feature,
          enabled: enabled.includes(feature),
        })),
        { transaction }
      );
      return created;
    });

    // The organization exists now, so one failed invitation doesn't stop the others.
    const problems: { email: string; message: string }[] = [];
    const people = [{ email, firstName, lastName, ...ONBOARDING }, ...colleagues];
    for (const person of people) {
      try {
        const { refused, emailSent } = await send({
          ...person,
          organization,
          inviterId: request.user!.id,
          language,
          limited: false,
          onCreate: {
            initial_allowance: INITIAL_ALLOWANCE,
            app_settings: { preferredLanguage: language } as any,
          },
        });
        if (refused) problems.push({ email: person.email, message: `Not invited. ${INVITATION_REFUSALS[refused][1]}.` });
        else if (!emailSent) problems.push({ email: person.email, message: "The email failed. Use Resend below." });
      } catch (error) {
        logger.error(error, "Onboarding invitation error:");
        problems.push({ email: person.email, message: "Not invited. Something went wrong." });
      }
    }
    return sendResponse(response, 201, "Onboarding started", {
      organization_id: organization.organization_id,
      invited: people.length - problems.length,
      problems,
    });
  } catch (error: any) {
    if (error instanceof FullenrichFilterValidationError) return sendResponse(response, 400, error.message);
    logger.error(error, "Start onboarding error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};

// Never the token: it lets its holder join.
const INVITATION_FIELDS = [
  "invitation_id", "organization_id", "email", "firstName", "lastName", "role", "status", "expiryAt", "updatedAt",
] as any;

export const listOnboardings = async (request: Request, response: Response) => {
  try {
    const page = Math.max(1, Number.parseInt(String(request.query.page), 10) || 1);
    const { count, rows } = await Invitations.findAndCountAll({
      where: ONBOARDING,
      attributes: INVITATION_FIELDS,
      include: [{ model: Organizations, as: "organization", attributes: ["name", "defaultTargeting"] }],
      order: [["updatedAt", "DESC"], ["invitation_id", "ASC"]],
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    });
    // Everyone else who was invited, also by the customer.
    const others = await Invitations.findAll({
      where: { organization_id: rows.map((row) => row.organization_id), role: { [Op.ne]: ONBOARDING.role } },
      attributes: INVITATION_FIELDS,
      order: [["createdAt", "ASC"], ["email", "ASC"]],
    });
    const accounts = await Users.findAll({
      where: { email: [...rows, ...others].map(({ email }) => email) },
      attributes: ["id", "email", "organization_id", "lastSeen"],
    });

    const personOf = (row: any) => {
      const account = accounts.find((user) => user.email === row.email && user.organization_id === row.organization_id);
      const expired = row.status === "pending" && !(row.expiryAt && new Date(row.expiryAt) > new Date());
      return {
        id: row.invitation_id,
        email: row.email,
        role: row.role,
        name: [row.firstName, row.lastName].filter(Boolean).join(" "),
        status: expired ? "expired" : row.status,
        /** When the invitation was last sent, accepted or cancelled, depending on the status. */
        changedAt: row.updatedAt,
        expiryAt: row.expiryAt,
        userId: account?.id ?? null,
        lastSeen: account?.lastSeen ?? null,
      };
    };
    const onboardings = rows.map((row) => ({
      organization_id: row.organization_id,
      company: row.organization?.name ?? null,
      hasIcp: Boolean(row.organization?.defaultTargeting),
      people: [row, ...others.filter((other) => other.organization_id === row.organization_id)].map(personOf),
    }));
    return sendResponse(response, 200, "Onboardings retrieved", {
      onboardings,
      page,
      total: count,
      totalPages: Math.max(1, Math.ceil(count / PAGE_SIZE)),
      features: (Object.keys(FEATURES) as Feature[]).map((key) => ({
        key,
        name: FEATURES[key].name,
        description: FEATURES[key].description,
        default: FEATURES[key].default,
        usesIcp: ICP_FEATURES.includes(key),
      })),
    });
  } catch (error: any) {
    logger.error(error, "List onboardings error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};

export const resendOnboarding = async (request: Request, response: Response) => {
  try {
    const invitation = await Invitations.findOne({
      where: { invitation_id: request.params.id },
      include: [{ model: Organizations, as: "organization", attributes: ["organization_id", "name"] }],
    });
    if (!invitation || invitation.status === "accepted") {
      return sendResponse(response, 404, "Open invitation not found");
    }
    const { refused, emailSent } = await send({
      organization: invitation.organization,
      email: invitation.email,
      role: invitation.role,
      inviterId: request.user!.id,
      language: (invitation.app_settings as any)?.preferredLanguage,
      limited: false,
    });
    if (refused) return sendResponse(response, ...INVITATION_REFUSALS[refused]);
    return sendResponse(response, 200, "Invitation sent", { emailSent });
  } catch (error: any) {
    logger.error(error, "Resend onboarding error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};

export const cancelOnboarding = async (request: Request, response: Response) => {
  try {
    const [cancelled] = await Invitations.update(
      { status: "cancelled" },
      { where: { invitation_id: request.params.id, status: "pending" } }
    );
    if (!cancelled) return sendResponse(response, 404, "Open invitation not found");
    return sendResponse(response, 200, "Invitation cancelled");
  } catch (error: any) {
    logger.error(error, "Cancel onboarding error:");
    return sendResponse(response, 500, "Internal Server Error");
  }
};
