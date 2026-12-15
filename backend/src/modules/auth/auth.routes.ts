import { Router, type Response } from "express";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { env } from "../../config/env.js";
import { hashPassword, randomToken, sha256, signAccessToken, signRefreshToken, verifyPassword, verifyRefreshToken } from "../../lib/auth.js";
import { loadAuthContext, serializeUser } from "../../lib/context.js";
import { ApiError, asyncHandler, badRequest, forbidden, notFound, ok, unauthorized } from "../../lib/errors.js";
import { audit } from "../../lib/audit.js";
import { EmailVerificationToken, EmployeeProfile, Invitation, PasswordResetToken, Session, User } from "../../models/User.js";
import { sendEmailVerification, sendPasswordResetEmail, sendWelcomeEmail } from "../../lib/mail.js";
import { Role } from "../../models/Role.js";
import { authenticate } from "../../middleware/auth.js";

const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });
const emailSchema = z.object({ email: z.string().email() });
const resetSchema = z.object({ token: z.string().min(10), password: z.string().min(8).max(128) });

function setCookies(res: Response, access: string, refresh: string) {
  const secure = env.isProd;
  res.cookie("cw_access", access, { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: env.accessTtlMin * 60_000 });
  res.cookie("cw_refresh", refresh, { httpOnly: true, sameSite: "lax", secure, path: "/api/auth", maxAge: env.refreshTtlDays * 86400_000 });
}
/** Desktop/mobile clients (no cookie jar) identify via x-client: desktop and receive tokens in the JSON body. */
const wantsDesktop = (req: any) => req.headers?.["x-client"] === "desktop";

function clearCookies(res: Response) {
  res.cookie("cw_access", "", { httpOnly: true, path: "/", expires: new Date(0) });
  res.cookie("cw_refresh", "", { httpOnly: true, path: "/api/auth", expires: new Date(0) });
}

async function newSession(req: any, res: Response, user: any, roleCode: string) {
  const expiresAt = new Date(Date.now() + env.refreshTtlDays * 86400_000);
  const session = new Session({ user: user._id, refreshTokenHash: "pending", expiresAt, ip: req.ip ?? "", userAgent: req.headers["user-agent"] ?? "" });
  const refresh = signRefreshToken(String(session._id), String(user._id));
  session.refreshTokenHash = sha256(refresh);
  await session.save();
  const access = signAccessToken(user, roleCode, String(session._id));
  setCookies(res, access, refresh);
  return { access, refresh, sessionId: String(session._id) };
}

/** Thin wrapper kept for internal callers; real sending lives in lib/mail.ts (Nodemailer/SMTP). */
export async function sendResetEmail(email: string, token: string, name: string) {
  const r = await sendPasswordResetEmail({ email, token, name });
  return r.sent;
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false,
  // Key by IP + email so a whole office behind one NAT IP isn't locked out by one person's typos.
  keyGenerator: (req) => `${req.ip}:${String((req.body as any)?.email ?? "").toLowerCase()}`,
  message: { success: false, error: { code: "RATE_LIMITED", message: "Too many attempts for this account. Try again later." } },
});

export const authRouter = Router();

authRouter.post("/login", loginLimiter, asyncHandler(async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  const user = await User.findOne({ email: email.toLowerCase() }).select("+passwordHash").lean();
  const fail = async () => { await audit(req, null, email.toLowerCase(), "auth.login_failed", "User", "", {}); throw unauthorized("Invalid email or password"); };
  if (!user?.passwordHash) return fail();
  if (!(await verifyPassword(password, user.passwordHash))) return fail();
  if (["suspended", "deactivated", "archived"].includes(user.status)) throw forbidden("Account is not active. Contact an administrator.");
  if (user.status === "invited") throw forbidden("Please confirm your email (check your inbox for the verification link) or accept your invitation first.");
  const role = await Role.findById(user.role).lean();
  if (!role) return fail();
  const { access, refresh } = await newSession(req, res, user, role.code);
  await User.updateOne({ _id: user._id }, { lastLoginAt: new Date(), lastActiveAt: new Date() });
  await audit(req, String(user._id), user.email, "auth.login", "User", user._id, {});
  const me = await serializeUser(String(user._id));
  ok(res, { user: me, accessToken: access, ...(wantsDesktop(req) ? { refreshToken: refresh } : {}) });
}));

authRouter.post("/google", loginLimiter, asyncHandler(async (req, res) => {
  if (!env.googleClientId) throw badRequest("Google login is not configured");
  const { idToken } = z.object({ idToken: z.string().min(10) }).parse(req.body);
  const infoRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
  if (!infoRes.ok) throw unauthorized("Invalid Google token");
  const info = (await infoRes.json()) as any;
  if (info.aud !== env.googleClientId || info.email_verified !== "true" || !info.email) throw unauthorized("Invalid Google token");
  const email = String(info.email).toLowerCase();
  let user = await User.findOne({ email }).lean();
  if (!user) throw forbidden("No company account for this email. Ask an administrator to invite you.");
  if (["suspended", "deactivated", "archived"].includes(user.status)) throw forbidden("Account is not active");
  if (user.status === "invited") {
    await User.updateOne({ _id: user._id }, { status: "active", googleId: info.sub, emailVerifiedAt: new Date() });
    user = await User.findById(user._id).lean();
  } else if (!user.googleId || !user.emailVerifiedAt) {
    await User.updateOne({ _id: user._id }, { googleId: user.googleId ?? info.sub, emailVerifiedAt: user.emailVerifiedAt ?? new Date() });
  }
  const role = await Role.findById(user!.role).lean();
  if (!role) throw unauthorized("Invalid account");
  const { access, refresh } = await newSession(req, res, user!, role.code);
  await User.updateOne({ _id: user!._id }, { lastLoginAt: new Date() });
  await audit(req, String(user!._id), email, "auth.google_login", "User", user!._id, {});
  ok(res, { user: await serializeUser(String(user!._id)), accessToken: access, ...(wantsDesktop(req) ? { refreshToken: refresh } : {}) });
}));

authRouter.post("/refresh", asyncHandler(async (req, res) => {
  // Token sources: httpOnly cookie (web), JSON body {refreshToken} or Bearer refresh token (desktop/mobile, no cookie jar).
  const cookieToken = (req.cookies?.cw_refresh as string) ?? "";
  const bodyToken = typeof req.body?.refreshToken === "string" ? req.body.refreshToken : "";
  const bearerToken = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : "";
  const token = cookieToken || bodyToken || bearerToken;
  const viaToken = !cookieToken && (!!bodyToken || !!bearerToken);
  if (!token) throw unauthorized("No refresh session");
  let payload;
  try { payload = verifyRefreshToken(token); } catch { throw unauthorized("Invalid refresh session"); }
  const session = await Session.findById(payload.sid).lean();
  if (!session || session.revokedAt || session.expiresAt < new Date() || session.refreshTokenHash !== sha256(token)) throw unauthorized("Session expired");
  const ctx = await loadAuthContext(payload.sub);
  if (!ctx || ctx.status !== "active") throw forbidden("Account is not active");
  const user = await User.findById(payload.sub).lean();
  if (!user) throw unauthorized();
  const newRefresh = signRefreshToken(payload.sid, payload.sub);
  await Session.updateOne({ _id: payload.sid }, { refreshTokenHash: sha256(newRefresh), lastUsedAt: new Date() });
  const access = signAccessToken(user, ctx.roleCode, payload.sid);
  setCookies(res, access, newRefresh);
  ok(res, { user: await serializeUser(String(user._id)), accessToken: access, ...(viaToken || wantsDesktop(req) ? { refreshToken: newRefresh } : {}) });
}));

authRouter.post("/logout", asyncHandler(async (req, res) => {
  const token = ((req.cookies?.cw_refresh as string) ?? "")
    || (typeof req.body?.refreshToken === "string" ? req.body.refreshToken : "")
    || (req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : "");
  try {
    const payload = verifyRefreshToken(token);
    await Session.updateOne({ _id: payload.sid }, { revokedAt: new Date() });
    await audit(req, payload.sub, "", "auth.logout", "Session", payload.sid, {});
  } catch { /* already logged out */ }
  clearCookies(res);
  ok(res, { loggedOut: true });
}));

authRouter.post("/forgot-password", loginLimiter, asyncHandler(async (req, res) => {
  const { email } = emailSchema.parse(req.body ?? {});
  const user = await User.findOne({ email: email.toLowerCase() }).lean();
  let devToken: string | null = null;
  if (user && !["deactivated", "archived"].includes(user.status)) {
    const token = randomToken();
    await PasswordResetToken.create({ user: user._id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3600_000) });
    const profile = await EmployeeProfile.findOne({ user: user._id }).select("fullName").lean();
    await sendResetEmail(user.email, token, profile?.fullName ?? user.email);
    if (!env.isProd) devToken = token;
  }
  // Always generic — never reveal whether the account exists.
  ok(res, { message: "If an account exists for that email, a reset link has been sent.", ...(devToken ? { devResetToken: devToken } : {}) });
}));

authRouter.post("/reset-password", asyncHandler(async (req, res) => {
  const { token, password } = resetSchema.parse(req.body);
  const rec = await PasswordResetToken.findOne({ tokenHash: sha256(token), usedAt: null }).lean();
  if (!rec || rec.expiresAt < new Date()) throw badRequest("Reset link is invalid or expired");
  await PasswordResetToken.updateOne({ _id: rec._id }, { usedAt: new Date() });
  await User.updateOne({ _id: rec.user }, { passwordHash: await hashPassword(password), status: "active" });
  await Session.updateMany({ user: rec.user, revokedAt: null }, { revokedAt: new Date() });
  await audit(req, String(rec.user), "", "auth.password_reset", "User", rec.user, {});
  ok(res, { reset: true });
}));

authRouter.post("/accept-invite", asyncHandler(async (req, res) => {
  const { token, password, fullName } = z.object({ token: z.string().min(10), password: z.string().min(8).max(128), fullName: z.string().max(120).optional() }).parse(req.body);
  const invite = await Invitation.findOne({ tokenHash: sha256(token), status: "pending" }).lean();
  if (!invite || invite.expiresAt < new Date()) throw badRequest("Invitation is invalid or expired");
  let user = await User.findOne({ email: invite.email }).lean();
  if (!user) {
    if (!invite.role) throw badRequest("Invitation has no role assigned");
    user = await User.create({ email: invite.email, passwordHash: await hashPassword(password), status: "active", role: invite.role, emailVerifiedAt: new Date() });
    await EmployeeProfile.create({
      user: user._id, fullName: fullName ?? invite.fullName ?? invite.email.split("@")[0],
      department: invite.department ?? undefined, designation: invite.designation ?? "", manager: invite.manager ?? undefined,
      employeeCode: `EMP-${Date.now().toString(36).toUpperCase().slice(-6)}`, joiningDate: new Date(),
    });
  } else {
    await User.updateOne({ _id: user._id }, { passwordHash: await hashPassword(password), status: "active", emailVerifiedAt: new Date() });
    const prof = await EmployeeProfile.findOne({ user: user._id });
    if (!prof) await EmployeeProfile.create({ user: user._id, fullName: fullName ?? invite.fullName ?? invite.email.split("@")[0], department: invite.department ?? undefined, designation: invite.designation ?? "", manager: invite.manager ?? undefined, employeeCode: `EMP-${Date.now().toString(36).toUpperCase().slice(-6)}` });
    else if (fullName && !prof.fullName) prof.set({ fullName });
    if (prof) await prof.save().catch(() => undefined);
  }
  await Invitation.updateOne({ _id: invite._id }, { status: "accepted", acceptedAt: new Date() });
  await audit(req, String(user._id), invite.email, "auth.invite_accepted", "User", user._id, {});
  // Owning the invite link (delivered to the invited email) proves the address — welcome them.
  await sendWelcomeEmail({ email: user.email, name: fullName ?? invite.fullName ?? user.email.split("@")[0] });
  const role = await Role.findById(user.role).lean();
  const { access, refresh } = await newSession(req, res, user, role?.code ?? "employee");
  ok(res, { user: await serializeUser(String(user._id)), accessToken: access, ...(wantsDesktop(req) ? { refreshToken: refresh } : {}) });
}));

authRouter.post("/verify-email", asyncHandler(async (req, res) => {
  const { token } = z.object({ token: z.string().min(10) }).parse(req.body);
  const rec = await EmailVerificationToken.findOne({ tokenHash: sha256(token), usedAt: null }).lean();
  if (!rec || rec.expiresAt < new Date()) throw badRequest("Verification link is invalid or expired. Request a new one from the login page.");
  const user = await User.findById(rec.user).lean();
  if (!user) throw badRequest("Verification link is invalid or expired.");
  await EmailVerificationToken.updateOne({ _id: rec._id }, { usedAt: new Date() });
  await User.updateOne({ _id: user._id }, { status: "active", emailVerifiedAt: new Date() });
  await audit(req, String(user._id), user.email, "auth.email_verified", "User", user._id, {});
  const profile = await EmployeeProfile.findOne({ user: user._id }).select("fullName").lean();
  await sendWelcomeEmail({ email: user.email, name: profile?.fullName ?? user.email.split("@")[0] });
  ok(res, { verified: true, email: user.email });
}));

authRouter.post("/resend-verification", loginLimiter, asyncHandler(async (req, res) => {
  const { email } = emailSchema.parse(req.body ?? {});
  const user = await User.findOne({ email: email.toLowerCase() }).lean();
  let devToken: string | null = null;
  if (user && user.status === "invited" && !user.emailVerifiedAt) {
    const token = randomToken();
    await EmailVerificationToken.create({ user: user._id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 24 * 3600_000) });
    const profile = await EmployeeProfile.findOne({ user: user._id }).select("fullName").lean();
    await sendEmailVerification({ email: user.email, name: profile?.fullName ?? user.email.split("@")[0], token });
    if (!env.isProd) devToken = token;
  }
  ok(res, { message: "If an account is awaiting email confirmation, a new verification link has been sent.", ...(devToken ? { devVerificationToken: devToken } : {}) });
}));

authRouter.get("/me", authenticate, asyncHandler(async (req, res) => {
  ok(res, { user: await serializeUser(req.auth!.id) });
}));

authRouter.patch("/me/preferences", authenticate, asyncHandler(async (req, res) => {
  const prefs = z.object({ notificationPrefs: z.record(z.boolean()) }).parse(req.body);
  await User.updateOne({ _id: req.auth!.id }, { $set: Object.fromEntries(Object.entries(prefs.notificationPrefs).map(([k, v]) => [`notificationPrefs.${k}`, v])) });
  ok(res, { user: await serializeUser(req.auth!.id) });
}));

authRouter.post("/change-password", authenticate, asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(8).max(128) }).parse(req.body);
  const user = await User.findById(req.auth!.id).select("+passwordHash").lean();
  if (!user?.passwordHash || !(await verifyPassword(currentPassword, user.passwordHash))) throw unauthorized("Current password is incorrect");
  await User.updateOne({ _id: user._id }, { passwordHash: await hashPassword(newPassword) });
  await Session.updateMany({ user: user._id, _id: { $ne: req.sessionId }, revokedAt: null }, { revokedAt: new Date() });
  await audit(req, req.auth!.id, req.auth!.email, "auth.password_changed", "User", user._id, {});
  ok(res, { changed: true });
}));

authRouter.get("/sessions", authenticate, asyncHandler(async (req, res) => {
  const sessions = await Session.find({ user: req.auth!.id, revokedAt: null, expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 }).lean();
  ok(res, sessions.map((s) => ({ id: String(s._id), current: String(s._id) === req.sessionId, ip: s.ip, userAgent: s.userAgent, createdAt: s.createdAt, lastUsedAt: s.lastUsedAt, expiresAt: s.expiresAt })));
}));
authRouter.delete("/sessions/:id", authenticate, asyncHandler(async (req, res) => {
  const s = await Session.findOneAndUpdate({ _id: req.params.id, user: req.auth!.id }, { revokedAt: new Date() });
  if (!s) throw notFound("Session not found");
  if (String(s._id) === req.sessionId) clearCookies(res);
  ok(res, { revoked: true });
}));

// Google OAuth start URL helper (frontend redirects; token exchange above is the verifier)
authRouter.get("/google/url", (_req, res) => {
  if (!env.googleClientId) return res.status(400).json({ success: false, error: { code: "NOT_CONFIGURED", message: "Google login not configured" } });
  const params = new URLSearchParams({ client_id: env.googleClientId, redirect_uri: `${env.frontendUrl}/login/google-callback`, response_type: "code", scope: "openid email profile", prompt: "select_account" });
  ok(res, { url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` });
});
export { ApiError };
