# Architecture

## Overview

Modular monolith (one deployable backend, one SPA frontend). No microservices — the company is 10–30 people initially; the seams (storage provider interface, module boundaries, token-based API) leave room to grow without rewiring.

```
Browser (React SPA) ──HTTPS──► Express API ──► MongoDB (metadata, permissions, messages)
     ▲                         │  ├─► Socket.IO (authenticated rooms)
     │  ws                     │  ├─► StorageProvider ─► Local disk | S3/R2 | Nextcloud WebDAV
     └─────────────────────────┘  └─► AuditLog + TaskActivity (append-only records)
```

Future clients reuse the same API: mobile (Flutter) authenticates with `Authorization: Bearer <accessToken>`; the SPA is Tauri-compatible (no server-side rendering assumptions, path-based routing only).

## Backend modules (`backend/src/modules/*`)

| Module | Responsibility |
|---|---|
| `auth` | Login/refresh/logout, Google ID-token sign-in, invitations acceptance, password reset/change, sessions, preferences |
| `users` | Employee CRUD, invitations, status transitions (+session revocation, task/project reassignment), activity, avatars, directory views |
| `roles` | Role CRUD, permission catalog (DB-seeded), privilege-level guards |
| `organization` | Departments, teams, designations (designation ≠ role) |
| `projects` | Project CRUD, members (owner/manager/member/viewer), milestones, activity |
| `tasks` | Task CRUD, checklist/subtasks, comments/mentions, activity, bulk updates, recurrence-on-complete |
| `communication` | Conversations (DM/group), channels, messages, reactions/pins/replies, read receipts; shared `sendMessageCore` used by REST **and** Socket.IO |
| `files` | Folders/files/versions/shares/trash/purge, storage dashboard; `files.service` holds access rules + default folder tree |
| `notifications` | Notification center queries; `lib/notify` creates + real-time emits |
| `knowledge` | Versioned documents + announcements (fan-out notifications) |
| `dashboard`, `search`, `reports`, `admin` | Aggregates (permission-scoped), global search, reports, settings/integrations/audit |

Cross-cutting: `middleware/auth` (cookie-or-bearer authentication + active-account check, permission guard, CSRF header guard), `middleware/sanitize` (NoSQL-operator stripping, ObjectId validation), `lib/access` (project/task/knowledge visibility filters), `lib/audit`, `lib/realtime` (Socket.IO singleton), `lib/userSummary`.

## Authentication & sessions

- Access token: JWT (15 min) in an `httpOnly`, `SameSite=Lax` cookie (`cw_access`); also returned in the login body for mobile Bearer use. The web SPA never stores tokens in `localStorage`.
- Refresh token: JWT in an `httpOnly` cookie scoped to `/api/auth`, stored **hashed** in the `sessions` collection, rotated on every refresh. Logout/deactivation/password-change revokes sessions in DB (immediate effect, including Socket.IO which re-checks the session on connect).
- Cookie-authenticated mutations require the `x-csrf-protection: 1` custom header (the SPA sets it on every mutation); Bearer calls are CSRF-exempt by nature. CORS is an explicit origin allow-list with credentials.
- Passwords: bcrypt (12 rounds). Login rate-limited per IP+email. Deactivated/suspended accounts are rejected by the auth middleware even with an unexpired token.

## Authorization model

Three layers, all enforced server-side:

1. **Permission codes** (`backend/src/lib/permissions.ts` is the source of truth; mirrored into the `permissions` collection by seed). Roles carry code lists + a `privilegeLevel`. Nobody (except Super Admin) can assign/create a role at or above their own privilege — this is the privilege-escalation guard.
2. **Organization scope**: department heads see their department's projects/tasks; team leaders see their teams (`lib/access.ts` visibility filters). Employees see tasks they own/created or that belong to projects they're members of.
3. **Resource membership/grants**: project members, conversation/channel members, and file/folder `FilePermission` grants (user/department/project/company × view/download/edit/delete, optional expiry). Folder grants inherit to contained files. Guests get nothing by default — only explicit membership/grants.

Frontend permission checks only hide UI; every endpoint re-checks.

## Real-time (Socket.IO)

- Handshake auth: same access JWT via `Authorization`-style `auth.token` or the `cw_access` cookie; session must be active and account `active`.
- Rooms: `user:<id>` (notifications), `conversation:<id>`, `channel:<id>` — joined only after a membership check (public/general channels may be joined by any active user).
- Events: `message:new/updated/deleted`, `message:read`, `typing:start/stop`, `user:online/offline`, `notification:new`, `task:assigned/updated`, `project:updated`, `channel:updated`. Typing is ephemeral (never persisted). Message sends are idempotent via client-generated `clientId` (unique per sender), and REST + socket sends share one code path so room authorization can't diverge.

## Storage abstraction (company-owned files)

```ts
interface StorageProvider {
  put(key, data, mime)  // → { key, size, checksum }
  get(key)              // → Buffer
  delete(key)
  exists(key)
  signedUrl(key, ttlSec) // string (S3/R2) | null (stream through backend)
  usage()                // provider total/quota when available
  health()
}
```

- **LocalStorageProvider** — files under `STORAGE_LOCAL_PATH`, path-traversal-safe, checksummed naming (`files/<uuid>/<name>`). `signedUrl → null`; the backend streams bytes after authorization checks.
- **S3StorageProvider** — AWS SDK v3; works for S3 and Cloudflare R2 (`S3_ENDPOINT`). Returns short-lived (300 s) signed GET URLs from `/api/files/:id/download-url`.
- **NextcloudStorageProvider** — WebDAV (`PUT/GET/DELETE/MKCOL`) against a Nextcloud app-password; streamed through the backend.
- **GoogleDriveStorageProvider** — Drive API v3 with OAuth2 refresh-token auth against a *dedicated company* Google account (setup: `npm run google-drive-auth`). Files land in one app folder and are **never shared out of Drive** (all access goes through app permission checks). Chat uploads use hierarchical keys (`chats/<chat>/<sender>/<uuid>/<name>`) mirrored as real nested Drive folders — `Company Workspace/chats/<participants e.g. Jay&Viru>/<sender e.g. Jay>/` — via `POST /api/conversations/:id/attachments/upload` (channels equivalent); trashing/restoring in the app trashes/restores the Drive object(s) in sync. App folders/permissions stay in MongoDB metadata. **Retention:** Drive-backed files older than `GOOGLE_DRIVE_RETENTION_DAYS` (default 60) are auto-deleted from Drive by a daily sweep (`runDriveRetentionSweep`, also `POST /api/storage/retention/run` for admins) and soft-deleted in the app with an audit record.

MongoDB stores only metadata + permissions (`files`, `fileVersions`, `folders`, `filePermissions`). A file's `uploadedBy` is provenance, **not ownership**: deactivating an employee never deletes or transfers their uploaded company files away (Scenario D in tests).

**Migration procedure (local → S3/R2 or Nextcloud), preserving IDs/permissions:**

1. Configure the target provider's env vars; keep `STORAGE_PROVIDER` pointing at the source for the copy run.
2. Run `TARGET_STORAGE_PROVIDER=s3 npm run migrate-storage` (also supports `nextcloud`/`local`). It copies every current + historical version object and avatar, verifies checksums/sizes, then updates `storageProvider`/`storageKey` in MongoDB per record.
3. Spot-check downloads, then flip `STORAGE_PROVIDER` to the target and restart. Keep the old bucket/files until verified, then decommission.
4. Rollback: flip the env back — DB keys were rewritten, so keep a pre-migration `mongodump` + a copy of the old object store until sign-off.

If the configured provider is down, uploads return `503 STORAGE_UNAVAILABLE` with a clear message and **no DB record is created** (Scenario H); metadata listing still works and the storage dashboard flags `providerAvailable: false`.

## Data-model decisions & trade-offs

- **Single-node MongoDB in dev = no multi-document transactions.** Writes avoid needing them: multi-step creations clean up on failure (e.g. employee creation deletes the user if the profile fails), and tests cover the visible outcomes. For production you may run a replica set; the code paths remain correct without transaction support.
- **Embedded vs referenced**: checklist/subtasks/reactions/version-history are bounded embedded arrays (small, always read with their parent). Messages, comments, activities, versions and shares are separate collections (unbounded growth avoided; chat history is cursor-paginated, never loaded whole).
- **Soft deletes**: tasks/projects/files/folders/knowledge use `deletedAt`/`archivedAt`; permanent purge requires explicit permission + confirmation and removes storage objects for all versions.
- **Designation vs role** are separate fields/collections by design (job title vs permission set).

## Backup & recovery

RAID/mirroring is **not** a backup. Minimum viable strategy:

```bash
# MongoDB (metadata, messages, permissions — everything except file bytes)
mongodump --uri="$MONGODB_URI" --out=./backups/mongo-$(date +%F)

# File objects: rsync the local storage dir (or rclone the R2 bucket / Nextcloud data)
rsync -a storage-data/files/ backups/files-$(date +%F)/   # local provider example
```

- Schedule nightly dumps, copy them **off the app machine** (separate disk/host/object bucket), retain ≥ 14 daily + 4 weekly, and test a restore quarterly:
  `mongorestore --uri=... --drop ./backups/mongo-<date>` then point `STORAGE_LOCAL_PATH`/bucket env at the restored files and restart.
- Keep `backend/.env` secrets in a password manager (not only on the server). Losing JWT secrets only forces re-login; losing the DB + files loses the company record — back both up.
- Self-hosting: keep MongoDB/storage admin ports bound to localhost/private network only, serve via HTTPS, remote access via WireGuard/VPN — never expose 27017 publicly.

## Scaling notes (when you outgrow this)

- Chat/task list endpoints are cursor/page limited already. If message volume grows, add TTL/retention jobs for `sessions` and soft-deleted content, and index reviews per `docs/DATABASE_SCHEMA.md`.
- The SPA bundle is a single chunk (~660 KB minified) — route-level code-splitting is a listed follow-up (`DEVELOPMENT_STATUS.md`), not a correctness issue.
