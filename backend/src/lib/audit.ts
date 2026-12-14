import type { Request } from "express";
import { AuditLog } from "../models/System.js";

export async function audit(req: Request | null, actorId: string | null, actorEmail: string | undefined, action: string, entityType = "", entityId: unknown = "", metadata: Record<string, unknown> = {}) {
  try {
    await AuditLog.create({
      actor: actorId ?? undefined,
      actorEmail: actorEmail ?? "",
      action, entityType, entityId: entityId ? String(entityId) : "",
      metadata, ip: req?.ip ?? "",
    });
  } catch (e) {
    console.error("[audit] failed", e);
  }
}
export const auditFor = (req: Request, action: string, entityType = "", entityId: unknown = "", metadata = {}) =>
  audit(req, req.auth?.id ?? null, req.auth?.email, action, entityType, entityId, metadata);
