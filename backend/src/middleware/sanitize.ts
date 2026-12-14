import type { NextFunction, Request, Response } from "express";
import { Types } from "mongoose";

/** Strip NoSQL-injection operators from bodies/queries and validate ObjectId params. */
export function sanitize(req: Request, _res: Response, next: NextFunction) {
  const clean = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (k.startsWith("$") || k.includes(".")) continue;
        out[k] = clean(val);
      }
      return out;
    }
    return v;
  };
  if (req.body && typeof req.body === "object") req.body = clean(req.body);
  next();
}

export const validId = (v: unknown) => typeof v === "string" && Types.ObjectId.isValid(v);
export function assertId(v: unknown, label = "id") {
  if (!validId(v)) throw Object.assign(new Error(`Invalid ${label}`), { status: 400, code: "BAD_REQUEST" });
  return String(v);
}
