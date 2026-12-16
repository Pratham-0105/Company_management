import { Router, type Request } from "express";
import { randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { env, refreshSecret } from "../../config/env.js";
import { badRequest, ok, asyncHandler } from "../../lib/errors.js";
import { encryptToken } from "../../lib/tokenCrypto.js";
import { authenticate } from "../../middleware/auth.js";
import { MeetingConnection } from "../../models/MeetingConnection.js";

/**
 * Per-user Google / Zoom account connections for meeting-link creation.
 * Each employee connects their OWN account once (OAuth consent); meetings they
 * organize then get real Zoom/Meet links created on their account. Tokens are
 * stored AES-256-GCM encrypted (see lib/tokenCrypto.ts).
 * Redirect URIs to register in Google/Zoom OAuth apps:
 *   <your-app-origin>/api/calendar/google/callback
 *   <your-app-origin>/api/calendar/zoom/callback
 * (+ http://localhost:5050/api/calendar/<provider>/callback for local dev)
 */

const calClientId = () => env.googleCalendar.clientId || env.googleDrive.clientId;
const calClientSecret = () => env.googleCalendar.clientSecret || env.googleDrive.clientSecret;

function originOf(req: Request): string {
  const host = req.get("host") ?? "localhost:5050";
  const forwarded = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim();
  const proto = forwarded || (host.includes("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
const frontendBase = () => env.frontendOrigins[0] || env.frontendUrl;
void frontendBase;

function signState(userId: string, provider: "google" | "zoom") {
  return jwt.sign({ sub: userId, provider, nonce: randomBytes(12).toString("hex"), type: "oauth-state" }, refreshSecret(), { expiresIn: "10m" });
}
function verifyState(state: string, provider: "google" | "zoom"): string {
  const payload = jwt.verify(state, refreshSecret()) as { sub: string; provider: string; type: string };
  if (payload.type !== "oauth-state" || payload.provider !== provider || !payload.sub) throw new Error("Invalid state");
  return payload.sub;
}

async function upsertConnection(userId: string, provider: "google" | "zoom", data: { email: string; accessToken: string; refreshToken: string; expiresAt: Date; scopes?: string }) {
  await MeetingConnection.updateOne(
    { user: userId, provider },
    {
      $set: {
        email: data.email,
        accessTokenEnc: encryptToken(data.accessToken),
        refreshTokenEnc: encryptToken(data.refreshToken),
        expiresAt: data.expiresAt,
        scopes: data.scopes ?? "",
        updatedAt: new Date(),
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true },
  );
}

export const meetingIntegrationsRouter = Router();

// ---------- Google ----------
meetingIntegrationsRouter.get("/google/connect-url", authenticate, asyncHandler(async (req, res) => {
  if (!calClientId() || !calClientSecret()) throw badRequest("Google OAuth client is not configured on the server (GOOGLE_DRIVE_CLIENT_ID/SECRET or GOOGLE_CALENDAR_CLIENT_ID/SECRET)");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", calClientId());
  url.searchParams.set("redirect_uri", `${originOf(req)}/api/calendar/google/callback`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email https://www.googleapis.com/auth/calendar.events");
  url.searchParams.set("state", signState(req.auth!.id, "google"));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  ok(res, { url: url.toString() });
}));

meetingIntegrationsRouter.get("/google/callback", asyncHandler(async (req, res) => {
  const fail = (msg: string) => { console.error("[integrations:google]", msg); res.redirect(`${env.frontendOrigins[0]}/calendar?connect_error=google`); };
  try {
    const code = String(req.query.code ?? "");
    const state = String(req.query.state ?? "");
    if (!code) return fail("missing code");
    const userId = verifyState(state, "google");
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: calClientId(), client_secret: calClientSecret(), code,
        redirect_uri: `${originOf(req)}/api/calendar/google/callback`, grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!tokenRes.ok) return fail(`token exchange failed (${tokenRes.status})`);
    const tokens = (await tokenRes.json()) as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
    if (!tokens.refresh_token) return fail("no refresh token returned (revoke prior access at myaccount.google.com/permissions and retry)");
    const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(20_000),
    });
    const info = infoRes.ok ? (await infoRes.json()) as { email?: string } : {};
    await upsertConnection(userId, "google", {
      email: info.email ?? "",
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000),
      scopes: tokens.scope ?? "",
    });
    // Successful Google connection proves this workspace user is already on the
    // test-user allowlist (Testing mode) — auto-clear them from the admin checklist.
    try {
      const { User } = await import("../../models/User.js");
      const { CompanySettings } = await import("../../models/System.js");
      const wsUser = await User.findById(userId).select("email").lean();
      if (wsUser?.email) {
        await CompanySettings.updateOne({ key: "company" }, { $addToSet: { googleTestUsersConfirmed: wsUser.email.toLowerCase() } }, { upsert: true });
      }
    } catch { /* checklist bookkeeping is best-effort */ }
    res.redirect(`${env.frontendOrigins[0]}/calendar?connected=google`);
  } catch (e) {
    fail(e instanceof Error ? e.message : "callback failed");
  }
}));

meetingIntegrationsRouter.delete("/google", authenticate, asyncHandler(async (req, res) => {
  const conn = await MeetingConnection.findOne({ user: req.auth!.id, provider: "google" }).lean();
  if (conn?.refreshTokenEnc) {
    try {
      const { decryptToken } = await import("../../lib/tokenCrypto.js");
      await fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: decryptToken(conn.refreshTokenEnc) }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
    } catch { /* local disconnect still applies */ }
  }
  await MeetingConnection.deleteOne({ user: req.auth!.id, provider: "google" });
  ok(res, { disconnected: true });
}));

// ---------- Zoom ----------
meetingIntegrationsRouter.get("/zoom/connect-url", authenticate, asyncHandler(async (req, res) => {
  if (!env.zoom.clientId || !env.zoom.clientSecret) throw badRequest("Zoom OAuth client is not configured on the server (ZOOM_CLIENT_ID/SECRET)");
  const url = new URL("https://zoom.us/oauth/authorize");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", env.zoom.clientId);
  url.searchParams.set("redirect_uri", `${originOf(req)}/api/calendar/zoom/callback`);
  url.searchParams.set("state", signState(req.auth!.id, "zoom"));
  ok(res, { url: url.toString() });
}));

meetingIntegrationsRouter.get("/zoom/callback", asyncHandler(async (req, res) => {
  const fail = (msg: string) => { console.error("[integrations:zoom]", msg); res.redirect(`${env.frontendOrigins[0]}/calendar?connect_error=zoom`); };
  try {
    const code = String(req.query.code ?? "");
    const state = String(req.query.state ?? "");
    if (!code) return fail("missing code");
    const userId = verifyState(state, "zoom");
    const basic = Buffer.from(`${env.zoom.clientId}:${env.zoom.clientSecret}`).toString("base64");
    const redirectUri = `${originOf(req)}/api/calendar/zoom/callback`;
    const tokenRes = await fetch("https://zoom.us/oauth/token", {
      method: "POST",
      headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!tokenRes.ok) return fail(`token exchange failed (${tokenRes.status})`);
    const tokens = (await tokenRes.json()) as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
    if (!tokens.refresh_token) return fail("no refresh token returned");
    let email = "";
    try {
      const meRes = await fetch("https://api.zoom.us/v2/users/me", { headers: { authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(20_000) });
      if (meRes.ok) email = ((await meRes.json()) as { email?: string }).email ?? "";
    } catch { /* email optional */ }
    await upsertConnection(userId, "zoom", {
      email,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000),
      scopes: tokens.scope ?? "",
    });
    res.redirect(`${env.frontendOrigins[0]}/calendar?connected=zoom`);
  } catch (e) {
    fail(e instanceof Error ? e.message : "callback failed");
  }
}));

meetingIntegrationsRouter.delete("/zoom", authenticate, asyncHandler(async (req, res) => {
  await MeetingConnection.deleteOne({ user: req.auth!.id, provider: "zoom" });
  ok(res, { disconnected: true });
}));

// ---------- Status ----------
meetingIntegrationsRouter.get("/integrations/status", authenticate, asyncHandler(async (req, res) => {
  const conns = await MeetingConnection.find({ user: req.auth!.id }).select("provider email expiresAt").lean();
  const byProvider = (p: string) => {
    const c = conns.find((x: any) => x.provider === p);
    return c ? { connected: true, email: c.email ?? "", expiresAt: c.expiresAt ?? null } : { connected: false, email: "", expiresAt: null };
  };
  ok(res, { google: byProvider("google"), zoom: byProvider("zoom") });
}));
