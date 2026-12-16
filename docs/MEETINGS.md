# Meetings: real Zoom / Google Meet links (per-user connections)

Meeting links are created **on the organizer's own connected account** — not on a central
company mailbox. Each employee connects once from **Calendar → Your meeting accounts →
Connect Google / Connect Zoom**; after that, meetings they schedule carry real join links
(created via Zoom API / Google Calendar API `hangoutsMeet`), which are emailed to participants
(invite/update/cancel/reminder mails include the join link).

If the organizer hasn't connected the chosen provider (or the server has no central
credentials), the meeting saves with a clearly-flagged **placeholder link**
(`linkIsPlaceholder=true`, amber warning in the meeting details).

## Google Meet setup (one-time, ~5 min)
The OAuth client you created for Drive storage can be reused — just add the Calendar scope
(the `google-drive-auth` script now requests `drive.file + calendar.events`):

1. Google Cloud → **APIs & Services → Library**: enable **Google Calendar API** (in addition to Drive API)
2. Your OAuth client → **Authorized redirect URIs** — add:
   - `https://company-workspace.onrender.com/api/calendar/google/callback`
   - `http://localhost:5050/api/calendar/google/callback` (local dev)
3. Re-run the one-time auth **as each user who will organize meetings** won't work from one
   terminal script for everyone — instead each employee clicks **Connect Google** in their own
   browser (Calendar page) and consents as themselves. Tokens are stored AES-256-GCM encrypted
   (`ENCRYPTION_KEY` env or derived from `JWT_REFRESH_SECRET`).
4. Server env already needed: `GOOGLE_DRIVE_CLIENT_ID/SECRET` (reused as fallback for Calendar)
   — or set dedicated `GOOGLE_CALENDAR_CLIENT_ID/SECRET` (+ optional `GOOGLE_CALENDAR_REFRESH_TOKEN`
   for a central fallback account).

## Zoom setup (one-time, ~10 min)
1. <https://marketplace.zoom.us> → **Develop → Build App → OAuth** (User-Managed app)
2. Scopes to add: `meeting:write:admin`, `meeting:read:admin`, `user:read:admin`
3. Redirect URL whitelist: `https://company-workspace.onrender.com/api/calendar/zoom/callback`
   (plus `http://localhost:5050/api/calendar/zoom/callback` for local dev)
4. Copy **Client ID / Secret** into server env: `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`
   (`ZOOM_ACCOUNT_ID` only needed for the optional central Server-to-Server fallback)
5. Each organizer clicks **Connect Zoom** on the Calendar page and authorizes as themselves.

## Central fallbacks (optional, not per-user)
- Zoom Server-to-Server (`ZOOM_ACCOUNT_ID`) and Google service-account Calendar
  (`GOOGLE_SERVICE_ACCOUNT_*` + share calendar) still work as fallbacks when an organizer
  hasn't connected — links then are created on the central account. Per-user connections
  always take precedence.

## Zoom (default provider): central Server-to-Server setup (real links, 10 min)
Zoom is the default meeting option in the schedule form. The simplest real-link path is a
**company Zoom account + Server-to-Server OAuth app** (meetings are created on that Zoom
account; participants join via the emailed link with no Zoom account needed):

1. Create/sign in to a company Zoom account at <https://zoom.us> (free is fine — group meetings capped at 40 min)
2. <https://marketplace.zoom.us> → **Develop → Build App → Server-to-Server OAuth** → name it `Company Workspace`
3. **App Credentials** page: copy **Account ID, Client ID, Client Secret**
4. **Scopes:** add `meeting:write:admin`, `meeting:read:admin`, `user:read:admin` → Continue/Activate
5. Server env (Render): `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET` → redeploy → schedule a Zoom meeting: the link is real and joinable
6. Per-user Zoom connections (each organizer's own Zoom account) additionally work if a
   User-Managed OAuth app is configured with the same client credentials — organizer-connected
   tokens always take precedence over the central account.

## Test-user listing (Testing mode)
Google offers **no API** to add OAuth test users, and in Testing status only listed test users
can consent (refresh tokens also expire after 7 days). The workspace therefore tracks this for you:
when an employee is created/invited, Super Admins get an in-app notification, and
**Admin → Settings & Integrations → Google test users checklist** lists every active/invited
workspace email not yet marked added — add it in Google Auth Platform → Audience → Test users,
then click **Mark added in Google** (stored in `companySettings.googleTestUsersConfirmed`).
**Publishing the app** (Audience → Publish app, after completing Branding) removes the list
requirement entirely — any Google user can connect (unverified-app warning, 100-user lifetime cap).

## Notes
- Rescheduling/cancelling syncs to the provider when the organizer is connected
  (Zoom PATCH/DELETE, Calendar PATCH/DELETE with `sendUpdates=all`).
- Disconnecting Google/Zoom in Calendar revokes/deletes the stored connection immediately.
- OAuth apps in **Testing** mode: Google refresh tokens expire after 7 days — re-connect
  (Calendar → Disconnect → Connect) when prompted by a failed link creation.
