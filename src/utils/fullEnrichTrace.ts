import FullenrichApiTrace from "../models/FullenrichApiTrace";
import Users from "../models/Users";
import logger from "../logger";
import {
  getCurrentUser,
  getLeadGenContext,
  getRequestId,
} from "./requestContext";

export type FullenrichTraceInput = {
  direction: "outbound" | "inbound";
  operation: string;
  method: string;
  endpoint: string;
  statusCode?: number | null;
  success: boolean;
  requestPayload?: unknown;
  responsePayload?: unknown;
  errorMessage?: string | null;
  userId?: string | null;
  organizationId?: string | null;
};

const toJsonPayload = (value: unknown): Record<string, any> | null => {
  if (value === undefined || value === null) return null;
  if (typeof value === "object") return value as Record<string, any>;
  return { value };
};

export const traceFullenrichCall = (input: FullenrichTraceInput): void => {
  const caller = getCurrentUser();
  const leadGen = getLeadGenContext();
  let userId = input.userId ?? caller?.id ?? null;
  let organizationId = input.organizationId ?? null;

  void (async () => {
    if (userId && !organizationId) {
      try {
        const user = await Users.findByPk(userId, { attributes: ["organization_id"] });
        organizationId = user?.organization_id ?? null;
      } catch {
        organizationId = null;
      }
    }

    const record = {
      direction: input.direction,
      operation: input.operation,
      method: input.method,
      endpoint: input.endpoint,
      status_code: input.statusCode ?? null,
      success: input.success,
      request_payload: toJsonPayload(input.requestPayload),
      response_payload: toJsonPayload(input.responsePayload),
      error_message: input.errorMessage ?? null,
      user_id: userId,
      organization_id: organizationId,
      leadgen_run_id: leadGen?.runId ?? null,
      request_id: getRequestId() ?? null,
    };

    logger.info(
      {
        provider: "fullenrich",
        traceDirection: record.direction,
        operation: record.operation,
        method: record.method,
        endpoint: record.endpoint,
        statusCode: record.status_code,
        success: record.success,
        leadGenRunId: record.leadgen_run_id,
        requestId: record.request_id,
        userId: record.user_id,
        organizationId: record.organization_id,
        requestPayload: record.request_payload,
        responsePayload: record.response_payload,
        errorMessage: record.error_message,
      },
      "Fullenrich API trace"
    );

    try {
      await FullenrichApiTrace.create(record);
    } catch (error: any) {
      logger.error(
        { err: error, operation: record.operation },
        "Failed to persist Fullenrich API trace"
      );
    }
  })();
};
