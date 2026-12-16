import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { accessSecret, refreshSecret, env } from "../config/env.js";
import type { AuthUserContext } from "./permissions.js";

export const hashPassword = (plain: string) => bcrypt.hash(plain, env.bcryptRounds);
export const verifyPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);
export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("hex");

export interface AccessPayload { sub: string; email: string; role: string; sid: string; type: "access" }
export function signAccessToken(user: { _id: unknown; email: string }, roleCode: string, sessionId: string) {
  return jwt.sign({ sub: String(user._id), email: user.email, role: roleCode, sid: sessionId, type: "access" } satisfies AccessPayload,
    accessSecret(), { expiresIn: `${env.accessTtlMin}m` });
}
export function verifyAccessToken(token: string): AccessPayload {
  const p = jwt.verify(token, accessSecret()) as AccessPayload;
  if (p.type !== "access") throw new Error("Invalid token type");
  return p;
}
export function signRefreshToken(sessionId: string, userId: string) {
  return jwt.sign({ sub: userId, sid: sessionId, type: "refresh" }, refreshSecret(), { expiresIn: `${env.refreshTtlDays}d` });
}
export function verifyRefreshToken(token: string) {
  const p = jwt.verify(token, refreshSecret()) as { sub: string; sid: string; type: string };
  if (p.type !== "refresh") throw new Error("Invalid token type");
  return p;
}
export const notificationPrefsDefault = { inApp: true, taskAssigned: true, mentions: true, messages: true, files: true, announcements: true, meetings: true, email: false };
export type { AuthUserContext };
