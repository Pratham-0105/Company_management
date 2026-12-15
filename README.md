# Company Workspace

A secure, internal company workspace for a small startup (10–30 people at first): team messaging, tasks & projects, central company-owned file storage, a knowledge base, RBAC-administered employees, notifications, search, reports and audit logs — in one modular-monolith web app.

> This is an **internal tool for one company**, not a multi-tenant SaaS. Company data stays under company control: files uploaded by employees become company records in company-configured storage (local disk, Nextcloud, or S3/R2) — never in employees' personal Google Drives.

## Features

- **Auth & employees** — email/password + optional Google sign-in (existing invited employees only), secure httpOnly-cookie sessions with rotation, password reset, invitations, suspend/deactivate/reactivate with session revocation and task reassignment.
- **RBAC** — permission catalog + roles with privilege levels, enforced on the backend for every route, plus resource-level scoping (project membership, department, channel/DM membership, file shares). Super Admin / Admin / Department Head / Team Leader / Employee / Guest system roles, custom roles allowed.
- **Dashboard** — personal task stats, deadlines, conversations, files, notifications and activity; company overview for admins.
- **Communication** — DMs, group chats and channels (public/private/department/project/announcement) over REST + Socket.IO with typing indicators, read receipts, reactions, pins, replies, edits (windowed), attachments from company storage, presence and per-conversation search.
- **Tasks & projects** — list/Kanban/calendar views, checklist, subtasks, dependencies, recurrence, comments with mentions, activity history, bulk updates; projects with owner/manager/members/viewers and milestones.
- **Company files (central storage)** — folders, upload/download/preview, sharing (user/department/project/company, expiring), versions with restore, trash/restore/purge, storage dashboard with quotas. Storage behind a provider interface: **Local**, **S3-compatible (AWS S3 / Cloudflare R2)**, **Nextcloud WebDAV**, **Google Drive** (dedicated company account, with optional 60-day auto-delete retention).
- **Knowledge base & announcements**, **notification center** (real-time), **permission-filtered global search**, **reports** (tasks/projects/employees/storage), **admin panel** (employees, departments/teams/designations, roles & permission editor, audit logs, storage, settings, integrations), **audit logging**.

## Tech stack

- Frontend: React 18 + Vite + TypeScript + Tailwind CSS, React Router, TanStack Query, Socket.IO client, React Hook Form + Zod, Lucide icons. Custom shadcn-style component system (accessible primitives, no heavy UI kit).
- Backend: Node.js + Express + TypeScript, Mongoose/MongoDB, JWT access cookie (15 min) + rotating refresh sessions stored hashed in MongoDB, bcryptjs, Zod validation, Helmet/CORS/rate-limit, Socket.IO, Swagger/OpenAPI at `/api/docs`.
- Storage abstraction: `StorageProvider` interface (`put/get/delete/exists/signedUrl/usage/health`) with Local, S3/R2 and Nextcloud adapters. Swap via env var — no code changes. See `docs/ARCHITECTURE.md`.
- Mobile/desktop are future phases: the API already supports Bearer tokens for a Flutter client and the SPA can be wrapped in Tauri later.

## Quick start (local development)

Prerequisites: Node 22+, MongoDB running locally (or Docker for the compose stack below).

```bash
# 1. Backend env (gitignored) — set strong secrets + your Super Admin
cp .env.example backend/.env   # then edit backend/.env

# MONGO: local mongod on 27017, or:  docker compose up -d mongo   (requires Docker daemon)

# 2. Install + seed (creates roles, departments, default folders/channels, Super Admin from env)
cd backend && npm install && npm run seed

# 3. Run backend (terminal 1) — default port 5000; macOS note below
npm run dev

# 4. Run frontend (terminal 2)
cd ../frontend && npm install
echo 'VITE_API_URL=http://localhost:5000' > .env.local
npm run dev        # http://localhost:5173
```

Sign in with the `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` you set in `backend/.env`.

**macOS port note:** AirPlay Receiver occupies port 5000 on macOS. If the backend fails with `EADDRINUSE :::5000`, set `PORT=5050` in `backend/.env` and `VITE_API_URL=http://localhost:5050` in `frontend/.env.local`.

### Docker Compose (app profile)

```bash
cp .env.example backend/.env  # fill in secrets/seed admin
docker compose --profile app build --build-arg VITE_API_URL=http://localhost:5000 frontend
docker compose --profile app up -d
docker compose exec backend npm run seed
# Frontend: http://localhost:5173  ·  API: http://localhost:5000/api/health
```

(Only `mongo` starts by default: `docker compose up -d mongo`.)

### Free PaaS hosting (Render + Atlas; local storage now, S3-compatible later)

Step-by-step for a $0/month deployment (`*.onrender.com` URL, no domain needed): see **[HOSTING.md](HOSTING.md)**. The single-service production image is the root `Dockerfile` (SPA served by the backend), deployed via the `render.yaml` blueprint; first-boot Super Admin creation happens automatically with `AUTO_SEED=true`.

## Switching storage later (no rewrite)

```bash
# backend/.env
STORAGE_PROVIDER=s3
S3_BUCKET=your-bucket
S3_REGION=auto
S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com   # omit for AWS S3
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
MAX_FILE_MB=25
```

Then copy existing objects with the migration script (preserves file IDs/metadata/permissions):

```bash
cd backend
TARGET_STORAGE_PROVIDER=s3 npm run migrate-storage   # see docs/ARCHITECTURE.md
```

## Testing

```bash
cd backend && npm test   # integration tests against a disposable company-workspace-test DB
```

Covers: auth failures, privilege escalation, department file privacy, private projects, DM/channel privacy (REST + Socket.IO), file versions/trash/sharing rules, executable blocking, invitation + password-reset flows, deactivation (access revoked, files/tasks preserved/reassigned), audit logs, reports scoping, and the local storage adapter (checksum + path-traversal).

## Documentation

- `DEVELOPMENT_STATUS.md` — phase status, decisions, known limitations, next steps
- `docs/ARCHITECTURE.md` — architecture, storage abstraction + migration, backup/restore
- `docs/DATABASE_SCHEMA.md` — every collection: purpose, fields, relationships, indexes, access rules
- `docs/SECURITY.md` — security controls and production checklist
- API docs: `http://localhost:<PORT>/api/docs` (OpenAPI/Swagger) and `/api/openapi.json`

## Project layout

```
frontend/src/{pages,components,lib,store}     React SPA (modules per feature area)
backend/src/{modules,models,middleware,lib,services/storage,sockets,scripts}
docs/                                          architecture / schema / security
docker-compose.yml                             mongo (+ backend/frontend under --profile app)
```

## Production reminders

- Set `NODE_ENV=production` with strong `JWT_ACCESS_SECRET`/`JWT_REFRESH_SECRET` (the server refuses placeholder secrets in production), serve over HTTPS (secure cookies), and set `FRONTEND_URL` to your real origin(s).
- Keep MongoDB and storage admin ports off the public internet; back up MongoDB **and** the storage backend to a separate/off-site location (RAID is not a backup). See `docs/ARCHITECTURE.md` → Backup & recovery.
- Optional pieces stay optional until configured: Google sign-in (`GOOGLE_CLIENT_ID` + `VITE_GOOGLE_CLIENT_ID`), SMTP email (`SMTP_*`), S3/R2 or Nextcloud storage.
