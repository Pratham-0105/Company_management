import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import "../config/env.js"; // loads backend/.env into process.env

/**
 * One-time Google Drive authorization: obtains a refresh token for the
 * DEDICATED COMPANY Google account that will own the storage Drive files.
 *
 * Prerequisites (Google Cloud Console, 5 min):
 *  1. Create/select a project -> APIs & Services -> Library -> enable "Google Drive API"
 *  2. APIs & Services -> OAuth consent screen -> External -> app name "Company Workspace"
 *     -> add your company storage account (e.g. swamverseinfotek@gmail.com) as a Test user
 *  3. APIs & Services -> Credentials -> Create Credentials -> OAuth client ID (Web application)
 *     -> Authorized redirect URI: http://localhost:8080/oauth2callback
 *  4. Put the Client ID + Secret in backend/.env:
 *       GOOGLE_DRIVE_CLIENT_ID=...
 *       GOOGLE_DRIVE_CLIENT_SECRET=...
 *  5. Run: npm run google-drive-auth
 *     Your browser opens Google sign-in. Sign in with the COMPANY storage
 *     account (not a personal one), grant access, and this script prints the
 *     GOOGLE_DRIVE_REFRESH_TOKEN to paste into Render/.env. Done once — the
 *     server then refreshes access tokens forever with that refresh token.
 */
async function main() {
  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID ?? "";
  const clientSecret = process.env.GOOGLE_DRIVE_CLIENT_SECRET ?? "";
  const port = Number(process.env.GOOGLE_DRIVE_AUTH_PORT ?? 8080);
  const redirectUri = `http://localhost:${port}/oauth2callback`;
  if (!clientId || !clientSecret) {
    console.error("GOOGLE_DRIVE_CLIENT_ID and GOOGLE_DRIVE_CLIENT_SECRET must be set first.");
    console.error("Create them in Google Cloud Console (see the header comment of this script) and put them in backend/.env, then re-run: npm run google-drive-auth");
    process.exit(1);
  }
  const state = randomBytes(16).toString("hex");
  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  // drive.file (storage) + calendar.events (real Google Meet links via Calendar API) — one consent, one refresh token for both.
  authUrl.searchParams.set("scope", "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/calendar.events");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent");

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${port}`);
    if (url.pathname !== "/oauth2callback") { res.writeHead(404).end("Not found"); return; }
    const code = url.searchParams.get("code");
    const returnedState = url.searchParams.get("state");
    if (!code || returnedState !== state) {
      res.writeHead(400, { "content-type": "text/html" }).end("<h1>Authorization failed</h1><p>Missing code or invalid state. Close this tab and try again.</p>");
      return;
    }
    try {
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri, grant_type: "authorization_code" }),
      });
      if (!tokenRes.ok) throw new Error(`Token exchange failed (${tokenRes.status}): ${(await tokenRes.text()).slice(0, 300)}`);
      const json = (await tokenRes.json()) as { refresh_token?: string };
      if (!json.refresh_token) throw new Error("Google did not return a refresh token (consent may already have been granted — revoke the app at myaccount.google.com/permissions and retry).");
      res.writeHead(200, { "content-type": "text/html" }).end("<h1>✅ Connected</h1><p>You can close this tab and return to your terminal.</p>");
      console.log("\n=== Google Drive connected. Add these to backend/.env (local) and Render (Environment): ===");
      console.log(`STORAGE_PROVIDER=google-drive`);
      console.log(`GOOGLE_DRIVE_CLIENT_ID=${clientId}`);
      console.log(`GOOGLE_DRIVE_CLIENT_SECRET=${clientSecret}`);
      console.log(`GOOGLE_DRIVE_REFRESH_TOKEN=${json.refresh_token}`);
      console.log(`GOOGLE_CALENDAR_REFRESH_TOKEN=${json.refresh_token}`);
      console.log(`GOOGLE_DRIVE_RETENTION_DAYS=60`);
      console.log("Keep the refresh token + client secret private (like passwords). Never commit them.");
      server.close(() => process.exit(0));
    } catch (e) {
      res.writeHead(500, { "content-type": "text/html" }).end("<h1>Authorization failed</h1><p>See terminal output.</p>");
      console.error("\n[google-drive-auth] failed:", e instanceof Error ? e.message : e);
      server.close(() => process.exit(1));
    }
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  console.log(`[google-drive-auth] listening on ${redirectUri}`);
  console.log("[google-drive-auth] Open this URL in your browser and sign in with the COMPANY storage account:");
  console.log(authUrl.toString());
  setTimeout(() => { console.error("[google-drive-auth] timed out after 10 minutes"); server.close(() => process.exit(1)); }, 10 * 60_000).unref();
}
main().catch((e) => { console.error(e); process.exit(1); });
