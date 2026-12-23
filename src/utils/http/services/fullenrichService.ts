import logger from "../../../logger";
import { apiClient, ApiResponse } from "../apiClient";
import { getCurrentUser, getLeadGenContext } from "../../requestContext";
import { traceFullenrichCall } from "../../fullEnrichTrace";

export class FullenrichService {
  private readonly baseUrl = "https://app.fullenrich.com/api/v2";

  private get apiKey(): string {
    return process.env.FULLENRICH_API_KEY || "";
  }

  private headers() {
    if (!this.apiKey) {
      throw new Error("FULLENRICH_API_KEY is not configured");
    }

    return {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }

  private getContext() {
    const caller = getCurrentUser();
    const leadGen = getLeadGenContext();
    return {
      userId: caller?.id ?? null,
      leadGenRunId: leadGen?.runId ?? null,
    };
  }

  private async execute<T>(
    operation: string,
    method: "GET" | "POST",
    endpoint: string,
    requestPayload: unknown,
    executeRequest: () => Promise<ApiResponse<T>>
  ): Promise<ApiResponse<T>> {
    const context = this.getContext();

    try {
      logger.info(
        {
          provider: "fullenrich",
          operation,
          method,
          endpoint,
          requestPayload,
          leadGenRunId: context.leadGenRunId,
          userId: context.userId,
        },
        "Fullenrich API request started"
      );

      const response = await executeRequest();

      traceFullenrichCall({
        direction: "outbound",
        operation,
        method,
        endpoint,
        statusCode: response.status,
        success: response.success,
        requestPayload,
        responsePayload: response.data,
        userId: context.userId,
      });

      return response;
    } catch (error: any) {
      traceFullenrichCall({
        direction: "outbound",
        operation,
        method,
        endpoint,
        statusCode: error?.status,
        success: false,
        requestPayload,
        responsePayload: error?.originalError?.response?.data,
        errorMessage: error?.message || String(error),
        userId: context.userId,
      });

      throw error;
    }
  }

  async verifyKey<T = any>(): Promise<ApiResponse<T>> {
    const endpoint = "/account/keys/verify";
    return this.execute("verifyKey", "GET", endpoint, null, () =>
      apiClient.get<T>(`${this.baseUrl}${endpoint}`, { headers: this.headers() })
    );
  }

  async getCredits<T = any>(): Promise<ApiResponse<T>> {
    const endpoint = "/account/credits";
    return this.execute("getCredits", "GET", endpoint, null, () =>
      apiClient.get<T>(`${this.baseUrl}${endpoint}`, { headers: this.headers() })
    );
  }

  async searchPeople<T = any>(payload: Record<string, any>): Promise<ApiResponse<T>> {
    const endpoint = "/people/search";
    return this.execute("searchPeople", "POST", endpoint, payload, () =>
      apiClient.post<T>(`${this.baseUrl}${endpoint}`, payload, { headers: this.headers() })
    );
  }

  async searchCompanies<T = any>(payload: Record<string, any>): Promise<ApiResponse<T>> {
    const endpoint = "/company/search";
    return this.execute("searchCompanies", "POST", endpoint, payload, () =>
      apiClient.post<T>(`${this.baseUrl}${endpoint}`, payload, { headers: this.headers() })
    );
  }

  async startBulkEnrichment<T = any>(payload: Record<string, any>, retries?: number): Promise<ApiResponse<T>> {
    const endpoint = "/contact/enrich/bulk";
    return this.execute("startBulkEnrichment", "POST", endpoint, payload, () =>
      apiClient.post<T>(`${this.baseUrl}${endpoint}`, payload, { headers: this.headers(), ...(retries === undefined ? {} : { retries }) })
    );
  }

  async getBulkEnrichment<T = any>(enrichmentId: string): Promise<ApiResponse<T>> {
    const endpoint = `/contact/enrich/bulk/${encodeURIComponent(enrichmentId)}`;
    return this.execute("getBulkEnrichment", "GET", endpoint, { enrichmentId }, () =>
      apiClient.get<T>(`${this.baseUrl}${endpoint}`, { headers: this.headers() })
    );
  }

  async cancelBulkEnrichment<T = any>(enrichmentId: string): Promise<ApiResponse<T>> {
    const endpoint = `/contact/enrich/bulk/${encodeURIComponent(enrichmentId)}/cancel`;
    const payload = { enrichmentId };
    return this.execute("cancelBulkEnrichment", "POST", endpoint, payload, () =>
      apiClient.post<T>(`${this.baseUrl}${endpoint}`, {}, { headers: this.headers() })
    );
  }
}

export const fullenrichService = new FullenrichService();
