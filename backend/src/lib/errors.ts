import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const badRequest = (m = "Bad request", d?: unknown) => new ApiError(400, "BAD_REQUEST", m, d);
export const unauthorized = (m = "Authentication required") => new ApiError(401, "UNAUTHORIZED", m);
export const forbidden = (m = "You do not have permission to perform this action") => new ApiError(403, "FORBIDDEN", m);
export const notFound = (m = "Resource not found") => new ApiError(404, "NOT_FOUND", m);
export const conflict = (m: string) => new ApiError(409, "CONFLICT", m);

export const asyncHandler = (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };

export function ok(res: Response, data: unknown, status = 200) {
  return res.status(status).json({ success: true, data });
}
export function paginated(res: Response, items: unknown[], total: number, page: number, limit: number) {
  return ok(res, { items, pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
}
export function pageParams(req: Request) {
  const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? "50"), 10) || 50));
  return { page, limit, skip: (page - 1) * limit };
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    return res.status(422).json({ success: false, error: { code: "VALIDATION_ERROR", message: "Validation failed", details: err.flatten().fieldErrors } });
  }
  if (err instanceof ApiError) {
    return res.status(err.status).json({ success: false, error: { code: err.code, message: err.message, details: err.details } });
  }
  const e = err as { code?: number; name?: string; keyValue?: Record<string, unknown> };
  if (e?.code === 11000) {
    return res.status(409).json({ success: false, error: { code: "CONFLICT", message: `Duplicate value for ${Object.keys(e.keyValue ?? {}).join(", ")}` } });
  }
  if (e?.name === "CastError") {
    return res.status(400).json({ success: false, error: { code: "BAD_REQUEST", message: "Invalid id" } });
  }
  console.error("[error]", err);
  return res.status(500).json({ success: false, error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
}
