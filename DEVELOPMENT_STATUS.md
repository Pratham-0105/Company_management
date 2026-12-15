# Development Status

Last updated: 2026-12-15 (Phase 0–7 core implemented and tested locally; see below)

## Completed

### Phase 0 — Inspection & planning
- Empty workspace inspected (Node 22, MongoDB 8.2 local, Docker CLI present but daemon not running in this environment). Architecture, schema, RBAC and storage-abstraction designs in `docs/ARCHITECTURE.md` + `docs/DATABASE_SCHEMA.md`.

### Phase 1 — Foundation
- Backend (Express+TS, Mongoose, Zod, Helmet/CORS/rate-limits, CSRF header guard, sanitizer) and frontend (React+Vite+TS+Tailwind, TanStack Query, Router, RHF+Zod) bootstrapped.
- Auth: bcrypt passwords, httpOnly access cookie + rotating hashed refresh sessions, login rate-limit (per IP+email), logout, refresh, `/auth/me`, password change/reset, Google ID-token sign-in (existing employees only), session list/revoke.
- Super Admin seed script (`npm run seed`, env-driven, refuses placeholder password) creating roles, permission catalog, departments/designations, default folders/channels, company settings.
- Secure app shell (sidebar adapting to permissions, topbar search/notifications/profile, mobile drawer), dashboard aggregates from the API (no mock data).

### Phase 2 — Organization & RBAC
- Employee CRUD + invitations (link shown once), status lifecycle with session revocation and task/project reassignment on deactivation, activity views, avatar upload.
- Departments/teams/designations CRUD. Roles CRUD + permission editor with privilege-level escalation guards (tested).

### Phase 3 — Tasks & projects
- Projects with members/roles/milestones/activity; tasks with list/Kanban/calendar, checklist, subtasks, dependencies, recurrence, comments+mentions, attachments, bulk updates, activity history, My Tasks scoping.

### Phase 4 — Communication
- DMs/groups/channels over REST + Socket.IO (authenticated rooms, membership-checked joins), typing indicators, read receipts, presence, reactions, pins, replies, windowed edits, moderation deletes, message search, company-file attachments, idempotent sends (`clientId`).

### Phase 5 — Centralized storage
- `StorageProvider` interface with **Local** (exercised end-to-end + unit tests), **S3/R2** and **Nextcloud WebDAV** adapters (implemented; need real credentials to exercise). Folders, upload/download/preview, sharing with expiry, versions+restore, trash/restore/purge, quotas, storage dashboard, default company folder tree, `migrate-storage` script preserving IDs/permissions.

### Phase 6 — Knowledge, announcements, reports, search
- Versioned knowledge documents, announcements with fan-out notifications, notification center (real-time, preferences), permission-filtered global search, task/project/employee/storage reports (scoped), admin panel (overview/employees/organization/roles/storage/audit/settings/integrations + connection tests).

### Phase 7 — Security hardening (core)
- Backend authorization on every route, input validation, NoSQL sanitization, CSRF header guard, secure headers, safe errors, audit logging, file-type/size/quota/path-traversal protections.
- Automated integration tests (`cd backend && npm test`) covering auth failures, privilege escalation, department file privacy, private projects, DM/channel privacy incl. Socket.IO room joins, file versions/trash/sharing rules (view-only cannot download), executable blocking, invite + reset flows, deactivation semantics (access revoked; files remain; tasks reassigned), custom-role restrictions, dashboard/report scoping, and the storage adapter.

## In progress / partially verified
- **Docker deployment files** exist (`docker-compose.yml`, Dockerfiles) but were **not run end-to-end in this environment** because the Docker daemon isn't running here (local `mongod` + `tsx` were used instead). Verify `docker compose --profile app up` on a Docker host before relying on it.
- **S3/R2 + Nextcloud adapters** are implemented behind the same interface and typechecked, but only the Local provider has been exercised against live infrastructure (no credentials were available — none were invented).
- **Google sign-in** backend verification is implemented; the frontend button appears only when `VITE_GOOGLE_CLIENT_ID` + backend `GOOGLE_CLIENT_ID` are configured.
- **Email delivery** (SMTP) is implemented for reset/announcements plumbing; without SMTP config, reset links are dev-logged (and returned only outside production).

## Remaining (by design, ordered)
1. Phase 8: Flutter mobile client (same REST+Bearer+Socket.IO API) and optional Tauri wrapper — start only after web/API stability sign-off.
2. Phase 9: production deployment hardening — HTTPS reverse proxy, scheduled off-site backups + restore drill, monitoring/error tracking, log rotation.
3. Malware scanning hook (e.g. ClamAV) in the upload path before broadening allowed file types.
4. Retention/housekeeping jobs: purge expired sessions/invitations/trash per `fileRetentionDays`, archived-content review.
5. Frontend bundle code-splitting (single ~660 KB chunk today — warning only, works fine at this scale).
6. CSV employee import, message retention policies UI, finer report date-range filters — only if the team asks.

## Known limitations (honest list)
- Single-node MongoDB in dev → no multi-document transactions; writes use compensating cleanup (documented in ARCHITECTURE). Safe for this scale; revisit with a replica set if you scale up.
- Calendar/report dates use server-local day boundaries; per-user timezone is stored on the profile but not yet applied to server aggregates.
- Search is regex-based over names/titles/bodies (fine for 10–30 people; swap to a text index/$search when corpus grows).
- Recurring tasks generate the next occurrence on completion (daily/weekly/monthly from due date) — no complex RRULE support.
- No antivirus scanning yet (see above); executable extensions are blocked instead.
- Tests run against a disposable `company-workspace-test` database and require a reachable MongoDB at `TEST_MONGODB_URI` (default localhost:27017).

## Important decisions
- **Modular monolith**, cookie sessions for web + Bearer for future mobile, refresh rotation with hashed storage.
- **Company-owned storage only**: uploads are company records from the moment they land; personal drives are never the system of record. Google OAuth = identity only.
- **Roles ≠ designations**; privilege levels prevent self-escalation; guests get nothing without explicit grants.
- **Soft-delete first**; permanent purge is a privileged, confirmed action.
- Trade-off flagged at kickoff: single-node Mongo transactions — see above.

## Hosting (chosen: free PaaS)
- Render (free Docker web service, blueprint `render.yaml`) + MongoDB Atlas M0; storage starts on local disk (user chose to defer Cloudflare R2 / other object storage to a later phase — swap is env vars + `migrate-storage`, no code changes). Single production image (root `Dockerfile`) serves the built SPA same-origin; `AUTO_SEED=true` runs the idempotent bootstrap (`lib/bootstrap.ts`, shared with `npm run seed`) on first boot since free PaaS has no shell. Step-by-step: `HOSTING.md`.
- Status: code pushed to GitHub (`main`); Atlas cluster created by user. Pending: import the Render Blueprint + fill env vars (Atlas URI, seed admin). Docker/Render not yet exercised live (no accounts available here) — same caveat as the S3 adapter.

## Next recommended task
Complete the Render deploy per `HOSTING.md`, verify login + a file upload/download round-trip, then do a backup/restore drill (mongodump) before inviting the whole team; pick a persistent object store before relying on uploaded files (local disk on Render free is ephemeral).
