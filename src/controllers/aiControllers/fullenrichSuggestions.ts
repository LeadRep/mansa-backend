import { Request, Response } from "express";
import logger from "../../logger";
import { isFullenrichEnabledForUser } from "../../utils/fullenrichModule";
import { generateFullenrichAiSuggestions } from "../../utils/fullenrichAiSuggestions";
import sendResponse from "../../utils/http/sendResponse";

export const fullenrichSuggestions = async (request: Request, response: Response) => {
  const userId = request.user?.id;
  if (!userId) return sendResponse(response, 401, "Unauthorized");

  const { ICP, BP } = request.body ?? {};
  if (!ICP || typeof ICP !== "object" || Array.isArray(ICP) ||
      !BP || typeof BP !== "object" || Array.isArray(BP)) {
    return sendResponse(response, 400, "ICP and BP must be objects");
  }

  try {
    if (!(await isFullenrichEnabledForUser(userId))) {
      return sendResponse(response, 403, "FullEnrich is not enabled for this organization");
    }
    const suggestions = await generateFullenrichAiSuggestions(ICP, BP);
    return sendResponse(response, 200, "FullEnrich suggestions generated", suggestions);
  } catch (error: unknown) {
    logger.error({ err: error, userId }, "FullEnrich suggestion generation failed");
    return sendResponse(response, 502, "Could not generate FullEnrich suggestions. Please try again.");
  }
};
