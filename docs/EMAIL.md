# Email setup (Nodemailer / SMTP)

The app sends four kinds of mail from `backend/src/lib/mail.ts`:

| Email | When | Link |
|---|---|---|
| **Password reset** | "Forgot password?" | `/reset-password?token=…` (1 h, single-use) |
| **Invitation** | Admin invites an employee (Invite mode) | `/accept-invite?token=…` (7 days) → employee sets password |
| **Email confirmation** | Admin creates an employee with a temporary password | `/verify-email?token=…` (24 h, single-use) — account stays `invited` until clicked |
| **Welcome** | After invite acceptance or email confirmation | `/login` |

Google sign-in users are marked email-verified automatically (Google already verified the address).

## ⭐ Render free tier: use the Brevo HTTP API (SMTP ports are blocked)

Render **blocks outbound SMTP ports 25/465/587 on free web services** — connections hang and time out (`ETIMEDOUT`) even with perfect credentials. This is platform policy, not a config error. The fix is Brevo's HTTPS API (port 443), which the app uses automatically when `BREVO_API_KEY` is set:

1. Brevo → **SMTP & API → API Keys** tab → **Generate a new API key** (starts `xkeysib-…`, shown once — copy it)
2. Set env vars: `BREVO_API_KEY=<that key>` and keep `SMTP_FROM=Company Workspace <your verified sender email>` (the API uses it as the From address; the sender must be verified in Brevo → Settings → Senders)
3. Redeploy → **Admin → Settings & Integrations → Email → Test** verifies via `GET /v3/account`
4. SMTP vars may stay set as a fallback everywhere else; when `BREVO_API_KEY` is present it takes precedence. (Upgrading Render to a paid instance also unblocks SMTP ports 465/587.)

## Configure SMTP (pick one — both free)

### Option A — Brevo (recommended, no domain needed)
1. Sign up free at <https://www.brevo.com> (300 emails/day free).
2. Verify your sender email: **Senders, Domains & Dedicated IPs → Senders** → add/verify the address you'll send from.
3. **SMTP & API** (top right) → **SMTP** tab → copy the login + SMTP key it generates.
4. Set env vars (local: `backend/.env`; Render: **Environment** tab):
   ```
   SMTP_HOST=smtp-relay.brevo.com
   SMTP_PORT=587
   SMTP_USER=<your Brevo login email>
   SMTP_PASS=<Brevo SMTP key, not your account password>
   SMTP_FROM=Company Workspace <you@verified-sender.com>
   ```

### Option B — Gmail (your own Gmail address as sender)
1. Google account must have **2-Step Verification** on.
2. Create an **App Password**: <https://myaccount.google.com/apppasswords> (16 chars, shown once).
3. Env vars:
   ```
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=465
   SMTP_USER=<your full gmail address>
   SMTP_PASS=<the 16-char app password, spaces removed>
   SMTP_FROM=Company Workspace <your full gmail address>
   ```

Then **restart/redeploy** the backend (Render: env changes need a Manual Deploy). Test it: Admin Panel → **Settings & Integrations → SMTP → Test** (verifies the connection), then invite a test employee or use "Forgot password?" on yourself and check your inbox (also spam folder the first time).

## Behaviour without SMTP configured
Nothing breaks: sends become no-ops that log `[mail] SMTP not configured`. Admins still get a copyable invite/confirmation link in the employee modal, and in development (`NODE_ENV != production`) reset/verification links are logged to the server console and returned to the browser. **Configure SMTP before relying on self-service password reset** — without it, a locked-out employee needs an admin to issue a new invite/link.

## Notes
- `FRONTEND_URL` must be your real public app URL or links in emails will point at localhost.
- Never commit real SMTP credentials; `.env` files are gitignored. Rotate the SMTP key if it leaks.
- Old/invalid verification links: the `/verify-email` page has a resend form (generic response, no account enumeration), and admins can re-issue by editing/resending from the Employees tab.
