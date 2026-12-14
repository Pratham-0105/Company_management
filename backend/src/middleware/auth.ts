import type { NextFunction, Request, Response } from "express";
import { verifyAccessToken } from "../lib/auth.js";
import { loadAuthContext } from "../lib/context.js";
import { forbidden, unauthorized } from "../lib/errors.js";
import { hasPermission } from "../lib/permissions.js";
import { Session } from "../models/User.js";

declare global {
  namespace Express {
    interface Request {
      auth?: import("../lib/permissions.js").AuthUserContext;
      sessionId?: string;
      accessToken?: string;
    }
  }
}

function tokenFromReq(req: Request): string | null {
  const h = req.headers.authorization;
  if (h?.startsWith("Bearer ")) return h.slice(7);
  return (req.cookies?.cw_access as string) ?? null;
}

/** Authenticate via bearer token (mobile) or httpOnly cookie (web). Deactivated/suspended users are rejected immediately. */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = tokenFromReq(req);
    if (!token) throw unauthorized();
    const payload = verifyAccessToken(token);
    const session = await Session.findById(payload.sid).lean();
    if (!session || session.revokedAt || session.expiresAt < new Date()) throw unauthorized("Session expired or revoked");
    const ctx = await loadAuthContext(payload.sub);
    if (!ctx) throw unauthorized();
    if (ctx.status !== "active") throw forbidden("Account is not active");
    req.auth = ctx;
    req.sessionId = payload.sid;
    req.accessToken = token;
    next();
  } catch (e) {
    next(e);
  }
}

/** Optional auth: populates req.auth when a valid token is present, never rejects. */
export async function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = tokenFromReq(req);
    if (token) {
      const payload = verifyAccessToken(token);
      const ctx = await loadAuthContext(payload.sub);
      if (ctx && ctx.status === "active") { req.auth = ctx; req.sessionId = payload.sid; }
    }
  } catch { /* ignore */ }
  next();
}

export const requirePermission = (...codes: string[]) => (req: Request, _res: Response, next: NextFunction) => {
  if (!req.auth) return next(unauthorized());
  if (!hasPermission(req.auth, ...codes)) return next(forbidden(`Missing permission: ${codes.join(" or ")}`));
  next();
};

/** CSRF defence for cookie-authenticated mutations: require a custom header (simple cross-site requests cannot set it). Bearer calls are exempt. */
export function csrfGuard(req: Request, _res: Response, next: NextFunction) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const isBearer = req.headers.authorization?.startsWith("Bearer ");
  if (isBearer) return next();
  if (req.headers["x-csrf-protection"] === "1" || req.headers["x-requested-with"] === "XMLHttpRequest") return next();
  // Socket.IO transport and same-origin form posts also pass via Origin check fallback:
  const origin = req.headers.origin;
  if (origin && new URL(origin).host === req.headers.host) return next();
  next(forbidden("CSRF validation failed"));
}
