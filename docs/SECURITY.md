# Security

## Authentication & sessions
- Passwords hashed with bcrypt (12 rounds); hashes are `select:false` and never serialized.
- Access JWT (15 min) in `httpOnly` + `SameSite=Lax` cookie (`Secure` in production); refresh JWT (7 d, path-scoped to `/api/auth`) stored **SHA-256-hashed** in MongoDB sessions and **rotated** on every use. Logout, password change/reset, and account suspension/deactivation revoke sessions immediately (checked on every request and Socket.IO handshake).
- Login attempts rate-limited per IP+email (10 / 15 min) — per-email keying avoids locking out a whole office behind one NAT IP.
- Google sign-in verifies the ID token against Google's tokeninfo endpoint (audience must equal `GOOGLE_CLIENT_ID`, email verified) and only works for pre-created/invited employee accounts. It grants no file ownership.
- Password reset tokens are single-use, 1-hour, stored hashed; the forgot-password response is generic (no account enumeration). Without SMTP configured, reset links are only logged in development (and returned as `devResetToken` solely when `NODE_ENV != production`).

## Authorization (RBAC + resource scoping)
- Every protected endpoint authenticates, then checks permission codes server-side (`requirePermission`), then resource visibility/membership/grants. Hiding frontend buttons is never relied on.
- Privilege-level guard: non-Super-Admins cannot create/assign roles at or above their own privilege, cannot edit their own role, and cannot deactivate more-privileged accounts. This blocks the classic self-promotion attacks (covered by tests).
- Resource rules: project membership/ownership, department scope for heads, team scope for leaders, DM/group/channel membership, and file visibility + grants with folder inheritance. Search applies the same filters per bucket, so snippets never leak private content.

## Request hardening
- Helmet security headers, CORS origin allow-list (credentials only for configured frontends), 600 req/min/IP global limiter, JSON body cap (2 MB).
- CSRF: cookie-authenticated mutations require the `x-csrf-protection: 1` custom header (cross-site simple requests cannot set it); Bearer-token (mobile) calls are exempt. `SameSite=Lax` cookies add defense in depth.
- NoSQL injection: request bodies are sanitized (keys starting with `$` or containing `.` stripped), ids are ObjectId-validated, and all inputs pass Zod schemas (422 with field errors). Output is JSON-encoded; message/file content is rendered as text by React (no `dangerouslySetInnerHTML`).
- Errors are safe/generic externally (`INTERNAL_ERROR` for 500s) and logged server-side with the audit trail.

## Files & storage security
- Uploads validated by size (per-company `uploadMaxMb` + env cap) and blocked executable extensions (`.exe/.sh/.php/...` unless explicitly enabled); filenames sanitized; quota enforced against total active bytes.
- Objects live in private storage (local dir / bucket / Nextcloud) — never public URLs. Downloads stream through the backend after view+download authorization; S3/R2 additionally issues 300-second signed URLs. `X-Content-Type-Options: nosniff` is set; previews use inline disposition only with view access.
- Local provider resolves keys inside the storage root (path traversal blocked, unit-tested). Provider credentials exist only in backend env; integration status endpoints return configured/healthy booleans, never secrets.
- Known gap (documented, not hidden): no antivirus scanning hook yet — add a scanner (e.g. ClamAV) in the upload path before allowing broader file types. See DEVELOPMENT_STATUS.md.

## Audit & monitoring
- Append-only audit log for login success/failure, employee lifecycle, role/permission changes, project/task/file/channel actions, shares, settings and downloads — with actor, entity and IP. Task activities are recorded separately per task. Review via Admin → Audit Logs (`audit.view`).

## Secrets & configuration
- `.env` files are gitignored; `.env.example` contains placeholders only. Production refuses to boot with missing/placeholder JWT secrets.
- Never commit credentials; rotate JWT secrets to invalidate all sessions if compromised.
- MongoDB and storage must not be publicly reachable: bind to localhost/private network, expose only the app over HTTPS (WireGuard/VPN for admin access).

## Production checklist
- [ ] `NODE_ENV=production`, strong unique `JWT_ACCESS_SECRET` + `JWT_REFRESH_SECRET`
- [ ] HTTPS terminated in front of the app; `FRONTEND_URL` set to the real origin(s)
- [ ] `SEED_ADMIN_PASSWORD` strong and changed after first login (or re-seed with a new one)
- [ ] MongoDB on a private interface only; automated `mongodump` **and** file-storage backups to a separate location (tested restore)
- [ ] Storage provider configured deliberately (private bucket / Nextcloud), quota set
- [ ] SMTP configured if email notifications/password-reset email are required; otherwise plan a manual reset process
- [ ] Review roles: only intended people hold Super Admin/Admin; run `npm test` in CI on every change
