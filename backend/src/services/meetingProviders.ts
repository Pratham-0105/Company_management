import { randomBytes, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

/**
 * Meeting link providers.
 * - Zoom: real scheduled meetings via the Zoom Server-to-Server OAuth API when
 *   ZOOM_ACCOUNT_ID + ZOOM_CLIENT_ID + ZOOM_CLIENT_SECRET are configured.
 * - Google Meet: real Meet links via Google Calendar API (conferenceData
 *   hangoutsMeet) when either a service account (GOOGLE_SERVICE_ACCOUNT_EMAIL /
 *   _PRIVATE_KEY / GOOGLE_CALENDAR_ID) or the company account's OAuth refresh
 *   token with the calendar.events scope is configured (falls back to the
 *   Drive OAuth client/token — one consent covers both).
 * Without credentials we return clearly-flagged placeholder links
 * (linkIsPlaceholder=true) so the scheduling flow works end-to-end today and
 * upgrades transparently once credentials are added — see docs/EMAIL.md-style
 * setup notes in HOSTING.md/README. Provider sync errors are logged, never fatal.
 */
export interface ProviderMeetingInput {
  title: string;
  description?: string;
  startAt: Date;
  endAt: Date;
  timezone?: string;
  attendeeEmails?: string[];
}
export interface ProviderMeetingResult {
  link: string;
  providerMeetingId: string;
  placeholder: boolean;
}

const zoomConfigured = () => !!(env.zoom.accountId && env.zoom.clientId && env.zoom.clientSecret);
// Google Meet via service account OR via the company account's OAuth refresh token
// (falls back to the Drive OAuth client/token when calendar-specific ones are unset —
//  one consent granting drive.file + calendar.events covers both features).
const calClientId = () => env.googleCalendar.clientId || env.googleDrive.clientId;
const calClientSecret = () => env.googleCalendar.clientSecret || env.googleDrive.clientSecret;
const calRefreshToken = () => env.googleCalendar.refreshToken || env.googleDrive.refreshToken;
const googleConfigured = () =>
  !!(env.googleCalendar.serviceAccountEmail && env.googleCalendar.privateKey) ||
  !!(calRefreshToken() && calClientId() && calClientSecret());

async function zoomAccessToken(): Promise<string> {
  const basic = Buffer.from(`${env.zoom.clientId}:${env.zoom.clientSecret}`).toString("base64");
  const res = await fetch(`https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(env.zoom.accountId)}`, {
    method: "POST",
    headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Zoom token exchange failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const json = (await res.json()) as { access_token: string };
  return json.access_token;
}

async function googleAccessToken(): Promise<string> {
  if (env.googleCalendar.serviceAccountEmail && env.googleCalendar.privateKey) {
    const now = Math.floor(Date.now() / 1000);
    const assertion = jwt.sign(
      {
        iss: env.googleCalendar.serviceAccountEmail,
        scope: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar",
        aud: "https://oauth2.googleapis.com/token",
        exp: now + 3600,
        iat: now,
      },
      env.googleCalendar.privateKey,
      { algorithm: "RS256" },
    );
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Google Calendar token exchange failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    const json = (await res.json()) as { access_token: string };
    return json.access_token;
  }
  // OAuth user refresh-token path (company account consented via google-drive-auth with calendar scope).
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: calClientId(),
      client_secret: calClientSecret(),
      refresh_token: calRefreshToken(),
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Google Calendar token exchange failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const json = (await res.json()) as { access_token: string };
  return json.access_token;
}

const calId = () => encodeURIComponent(env.googleCalendar.calendarId || "primary");

export async function refreshZoomAccessToken(refreshToken: string): Promise<{ accessToken: string; refreshToken?: string; expiresAt: Date }> {
  const basic = Buffer.from(`${env.zoom.clientId}:${env.zoom.clientSecret}`).toString("base64");
  const res = await fetch("https://zoom.us/oauth/token", {
    method: "POST",
    headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Zoom refresh failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const json = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
  return { accessToken: json.access_token, refreshToken: json.refresh_token, expiresAt: new Date(Date.now() + (json.expires_in ?? 3600) * 1000) };
}

export async function refreshGoogleAccessToken(refreshToken: string): Promise<{ accessToken: string; expiresAt: Date }> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: calClientId(), client_secret: calClientSecret(),
      refresh_token: refreshToken, grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Google refresh failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const json = (await res.json()) as { access_token: string; expires_in?: number };
  return { accessToken: json.access_token, expiresAt: new Date(Date.now() + (json.expires_in ?? 3600) * 1000) };
}

export async function createProviderMeeting(type: "zoom" | "google-meet", input: ProviderMeetingInput, organizerAccessToken?: string): Promise<ProviderMeetingResult> {
  try {
    if (type === "zoom" && (organizerAccessToken || zoomConfigured())) {
      const token = organizerAccessToken || await zoomAccessToken();
      const duration = Math.max(1, Math.round((input.endAt.getTime() - input.startAt.getTime()) / 60_000));
      const res = await fetch("https://api.zoom.us/v2/users/me/meetings", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          topic: input.title,
          type: 2, // scheduled meeting
          start_time: input.startAt.toISOString(),
          duration,
          timezone: input.timezone || "Asia/Kolkata",
          agenda: input.description ?? "",
          settings: { join_before_host: true, mute_upon_entry: true },
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`Zoom create failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
      const json = (await res.json()) as { id?: number | string; join_url?: string };
      if (json.join_url) return { link: json.join_url, providerMeetingId: String(json.id ?? ""), placeholder: false };
    }
    if (type === "google-meet" && (organizerAccessToken || googleConfigured())) {
      const token = organizerAccessToken || await googleAccessToken();
      const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${calId()}/events?conferenceDataVersion=1&sendUpdates=all`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          summary: input.title,
          description: input.description ?? "",
          start: { dateTime: input.startAt.toISOString(), timeZone: input.timezone || "Asia/Kolkata" },
          end: { dateTime: input.endAt.toISOString(), timeZone: input.timezone || "Asia/Kolkata" },
          attendees: (input.attendeeEmails ?? []).filter(Boolean).map((email) => ({ email })),
          conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } } },
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`Google Calendar create failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
      const json = (await res.json()) as { id?: string; hangoutLink?: string };
      if (json.hangoutLink) return { link: json.hangoutLink, providerMeetingId: json.id ?? "", placeholder: false };
    }
  } catch (e) {
    console.error(`[meetings] ${type} provider create failed, using placeholder link:`, e instanceof Error ? e.message : e);
  }
  // Placeholder (no credentials, or provider error): clearly flagged so the UI can warn.
  if (type === "zoom") {
    const id = String(Math.floor(100000000 + Math.random() * 900000000));
    return { link: `https://zoom.us/j/${id}`, providerMeetingId: "", placeholder: true };
  }
  const code = () => Array.from(randomBytes(3)).map((b) => String.fromCharCode(97 + (b % 26))).join("");
  return { link: `https://meet.google.com/${code()}-${code()}-${code()}`, providerMeetingId: "", placeholder: true };
}

export async function updateProviderMeeting(type: string, providerMeetingId: string, input: ProviderMeetingInput, organizerAccessToken?: string): Promise<void> {
  if (!providerMeetingId) return;
  try {
    if (type === "zoom" && (organizerAccessToken || zoomConfigured())) {
      const token = organizerAccessToken || await zoomAccessToken();
      const duration = Math.max(1, Math.round((input.endAt.getTime() - input.startAt.getTime()) / 60_000));
      await fetch(`https://api.zoom.us/v2/users/me/meetings/${encodeURIComponent(providerMeetingId)}`, {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ topic: input.title, start_time: input.startAt.toISOString(), duration, timezone: input.timezone || "Asia/Kolkata", agenda: input.description ?? "" }),
        signal: AbortSignal.timeout(20_000),
      });
    } else if (type === "google-meet" && (organizerAccessToken || googleConfigured())) {
      const token = organizerAccessToken || await googleAccessToken();
      await fetch(`https://www.googleapis.com/calendar/v3/calendars/${calId()}/events/${encodeURIComponent(providerMeetingId)}?conferenceDataVersion=1&sendUpdates=all`, {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          summary: input.title,
          description: input.description ?? "",
          start: { dateTime: input.startAt.toISOString(), timeZone: input.timezone || "Asia/Kolkata" },
          end: { dateTime: input.endAt.toISOString(), timeZone: input.timezone || "Asia/Kolkata" },
          attendees: (input.attendeeEmails ?? []).filter(Boolean).map((email) => ({ email })),
        }),
        signal: AbortSignal.timeout(20_000),
      });
    }
  } catch (e) {
    console.error(`[meetings] ${type} update sync failed (DB updated anyway):`, e instanceof Error ? e.message : e);
  }
}

export async function deleteProviderMeeting(type: string, providerMeetingId: string, organizerAccessToken?: string): Promise<void> {
  if (!providerMeetingId) return;
  try {
    if (type === "zoom" && (organizerAccessToken || zoomConfigured())) {
      const token = organizerAccessToken || await zoomAccessToken();
      await fetch(`https://api.zoom.us/v2/users/me/meetings/${encodeURIComponent(providerMeetingId)}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20_000),
      });
    } else if (type === "google-meet" && (organizerAccessToken || googleConfigured())) {
      const token = organizerAccessToken || await googleAccessToken();
      await fetch(`https://www.googleapis.com/calendar/v3/calendars/${calId()}/events/${encodeURIComponent(providerMeetingId)}?sendUpdates=all`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20_000),
      });
    }
  } catch (e) {
    console.error(`[meetings] ${type} delete sync failed (DB updated anyway):`, e instanceof Error ? e.message : e);
  }
}
