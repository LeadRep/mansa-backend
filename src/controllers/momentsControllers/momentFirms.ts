import { Request, Response } from "express";
import { validate as isUuid } from "uuid";
import { database } from "../../configs/database/database";
import logger from "../../logger";
import MomentFirm, { FIRM_KINDS, FirmKind } from "../../models/MomentFirm";
import sendResponse from "../../utils/http/sendResponse";
import { checkNewFirms } from "../../utils/services/moments/firmNews";
import { parseFirms } from "../../utils/services/moments/firms";

export const MAX_FIRMS: Record<FirmKind, number> = { watch: 100, hide: 200 };
const MAX_INPUT = 50000;

const listFirms = (userId: string) =>
  MomentFirm.findAll({
    where: { user_id: userId },
    attributes: ["id", "domain", "name", "kind"],
    order: [["domain", "ASC"]],
  });

export const getMomentFirms = async (request: Request, response: Response) => {
  try {
    sendResponse(response, 200, "Firms retrieved", { firms: await listFirms(request.user!.id), limits: MAX_FIRMS });
  } catch (error) {
    logger.error(error, "Moments: reading firms failed");
    sendResponse(response, 500, "Failed to read firms");
  }
};

export const addMomentFirms = async (request: Request, response: Response) => {
  try {
    const userId = request.user!.id;
    const { kind, text } = request.body ?? {};
    if (!FIRM_KINDS.includes(kind) || typeof text !== "string" || !text.trim() || text.length > MAX_INPUT) {
      sendResponse(response, 400, "kind must be watch or hide, and text must list at least one firm");
      return;
    }
    const { firms, invalid } = parseFirms(text);
    const known = new Map((await listFirms(userId)).map((firm) => [firm.domain, firm.kind]));
    const others = firms.filter((firm) => known.get(firm.domain) !== kind).length;
    const current = [...known.values()].filter((k) => k === kind).length;
    if (current + others > MAX_FIRMS[kind as FirmKind]) {
      sendResponse(response, 422, `This list holds up to ${MAX_FIRMS[kind as FirmKind]} firms`);
      return;
    }
    if (firms.length) {
      // A firm already on the other list moves to this one.
      await database.transaction((transaction) =>
        MomentFirm.bulkCreate(
          firms.map((firm) => ({ ...firm, user_id: userId, kind })),
          { updateOnDuplicate: ["kind", "updatedAt" as any], conflictAttributes: ["user_id", "domain"], transaction }
        )
      );
    }
    // Runs on after the reply, so the first news does not wait for Monday.
    if (kind === "watch") void checkNewFirms(firms.map((firm) => firm.domain));
    sendResponse(response, 200, "Firms saved", { firms: await listFirms(userId), limits: MAX_FIRMS, added: others, invalid });
  } catch (error) {
    logger.error(error, "Moments: saving firms failed");
    sendResponse(response, 500, "Failed to save firms");
  }
};

export const removeMomentFirm = async (request: Request, response: Response) => {
  try {
    const { id } = request.params;
    const removed = isUuid(id) ? await MomentFirm.destroy({ where: { id, user_id: request.user!.id } }) : 0;
    if (!removed) {
      sendResponse(response, 404, "Firm not found");
      return;
    }
    sendResponse(response, 200, "Firm removed");
  } catch (error) {
    logger.error(error, "Moments: removing a firm failed");
    sendResponse(response, 500, "Failed to remove the firm");
  }
};
