import { Response } from "express";
import { hideProviderName } from "../hideProviderName";

const sendResponse = (
  res: Response,
  statusCode: number,
  message: string,
  data?: any,
  errorMessage?:string
): void => {
  const isAdminPage = /^\/v1\/admin(\/|$)/.test(res.req?.originalUrl ?? "");
  const clean = isAdminPage ? (text?: string) => text : hideProviderName;
  res.status(statusCode).json({
    status: statusCode === 200 ? "success" : "error",
    message: clean(message),
    error: statusCode === 200 ? false : true,
    data: data || null,
    errorMessage: clean(errorMessage) || null
  });
};

export default sendResponse;
