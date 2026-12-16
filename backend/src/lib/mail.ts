import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../config/env.js";
import { CompanySettings } from "../models/System.js";

/**
 * Transactional email via Nodemailer/SMTP.
 * Configure with SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / SMTP_FROM
 * (see .env.example: Gmail App Password or Brevo free relay both work).
 * Without SMTP config every send is a safe no-op returning { sent: false } —
 * callers fall back to showing the link to an admin / logging it in dev.
 */

let transporter: Transporter | null | undefined;
/** Mail is configured if a Brevo API key (HTTPS — works on Render free, where SMTP ports are blocked) or SMTP settings are present. */
export function isMailConfigured(): boolean {
  return !!env.brevoApiKey || !!env.smtp.host;
}
export function mailProviderName(): string {
  return env.brevoApiKey ? "brevo-api" : env.smtp.host ? "smtp" : "none";
}
function parseSender(): { email: string; name: string } {
  const from = env.smtp.from || "";
  const m = from.match(/^(.*?)\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim() || "Company Workspace", email: m[2].trim() };
  return { name: "Company Workspace", email: from.includes("@") ? from.trim() : env.smtp.user || "" };
}
function getTransporter(): Transporter | null {
  if (transporter !== undefined) return transporter;
  if (!env.smtp.host) { transporter = null; return null; }
  transporter = nodemailer.createTransport({
    host: env.smtp.host,
    port: env.smtp.port,
    secure: env.smtp.port === 465,
    auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass } : undefined,
  });
  return transporter;
}

/** Brevo HTTP API (port 443) — the Render-free-compatible path: Render blocks outbound SMTP ports 25/465/587 on free services. */
async function brevoApiSend(opts: { to: string; subject: string; text: string; html?: string }): Promise<SendResult> {
  const sender = parseSender();
  try {
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": env.brevoApiKey, "accept": "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        sender,
        to: [{ email: opts.to }],
        subject: opts.subject,
        textContent: opts.text,
        htmlContent: opts.html,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error(`[mail] Brevo API ${res.status} for "${opts.subject}" to ${opts.to}: ${body.slice(0, 300)}`);
      return { sent: false, error: `Brevo API ${res.status}: ${body.slice(0, 200)}` };
    }
    console.log(`[mail:brevo-api] sent "${opts.subject}" to ${opts.to}`);
    return { sent: true };
  } catch (e) {
    console.error(`[mail:brevo-api] failed "${opts.subject}" to ${opts.to}:`, e);
    return { sent: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function verifySmtp(): Promise<void> {
  if (env.brevoApiKey) {
    const res = await fetch("https://api.brevo.com/v3/account", {
      headers: { "api-key": env.brevoApiKey, "accept": "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Brevo API check failed (${res.status}): ${body.slice(0, 200)}`);
    }
    return;
  }
  const t = getTransporter();
  if (!t) throw new Error("Mail is not configured (set BREVO_API_KEY or SMTP_HOST in backend/.env)");
  await t.verify();
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function companyName(): Promise<string> {
  try {
    const s = await CompanySettings.findOne({ key: "company" }).select("companyName").lean();
    return s?.companyName ?? "Company Workspace";
  } catch { return "Company Workspace"; }
}

export interface SendResult { sent: boolean; error?: string }

export async function sendMail(opts: { to: string; subject: string; text: string; html?: string; devLink?: string }): Promise<SendResult> {
  // Brevo HTTP API first when configured (works everywhere, incl. Render free where SMTP ports are blocked).
  if (env.brevoApiKey) return brevoApiSend(opts);
  const t = getTransporter();
  if (!t) {
    if (!env.isProd) {
      console.log(`[mail:dev] (SMTP not configured) to=${opts.to} subject="${opts.subject}"${opts.devLink ? ` link=${opts.devLink}` : ""}`);
    } else {
      console.log(`[mail] SMTP not configured; skipped "${opts.subject}" to ${opts.to}`);
    }
    return { sent: false, error: "SMTP not configured" };
  }
  try {
    await t.sendMail({ from: env.smtp.from, to: opts.to, subject: opts.subject, text: opts.text, html: opts.html });
    console.log(`[mail] sent "${opts.subject}" to ${opts.to}`);
    return { sent: true };
  } catch (e) {
    console.error(`[mail] failed to send "${opts.subject}" to ${opts.to}:`, e);
    return { sent: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function layout(title: string, bodyHtml: string, buttonText: string, buttonUrl: string, company: string) {
  return `<div style="font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f6f7f8;padding:32px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;overflow:hidden;">
      <tr><td style="padding:28px 32px 8px 32px;">
        <div style="font-size:15px;font-weight:700;color:#141b24;">${escapeHtml(company)}</div>
        <h1 style="font-size:20px;line-height:1.3;color:#141b24;margin:16px 0 8px 0;">${escapeHtml(title)}</h1>
        <div style="font-size:14px;line-height:1.65;color:#3c4a5c;">${bodyHtml}</div>
      </td></tr>
      <tr><td style="padding:20px 32px 4px 32px;">
        <a href="${escapeHtml(buttonUrl)}" style="display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 22px;border-radius:10px;">${escapeHtml(buttonText)}</a>
      </td></tr>
      <tr><td style="padding:16px 32px 28px 32px;font-size:12px;line-height:1.6;color:#68788c;">
        If the button doesn't work, copy this link into your browser:<br><span style="word-break:break-all;color:#1d4ed8;">${escapeHtml(buttonUrl)}</span><br><br>
        If you didn't request this, you can ignore this email — nothing will change.</td></tr>
    </table>
    <div style="font-size:11px;color:#8b98a8;padding:16px;">Sent by ${escapeHtml(company)} · Internal workspace</div>
  </td></tr></table></div>`;
}

export async function sendPasswordResetEmail(opts: { email: string; name: string; token: string }): Promise<SendResult> {
  const company = await companyName();
  const url = `${env.frontendUrl}/reset-password?token=${opts.token}`;
  const first = escapeHtml((opts.name || "there").split(" ")[0]);
  return sendMail({
    to: opts.email,
    subject: `Reset your ${company} password`,
    text: `Hello ${opts.name},\n\nReset your password (valid 1 hour):\n${url}\n\nIf you did not request this, ignore this email.`,
    html: layout("Reset your password", `<p>Hi ${first},</p><p>We received a request to reset your password. Click below to choose a new one — the link is valid for 1 hour.</p>`, "Reset password", url, company),
    devLink: url,
  });
}

export async function sendEmailVerification(opts: { email: string; name: string; token: string }): Promise<SendResult> {
  const company = await companyName();
  const url = `${env.frontendUrl}/verify-email?token=${opts.token}`;
  const first = escapeHtml((opts.name || "there").split(" ")[0]);
  return sendMail({
    to: opts.email,
    subject: `Confirm your email for ${company}`,
    text: `Hello ${opts.name},\n\nYour ${company} account has been created. Confirm your email to activate it (valid 24 hours):\n${url}\n\nOnce confirmed, sign in with the email and password your administrator gave you.`,
    html: layout("Confirm your email", `<p>Hi ${first},</p><p>Your <b>${escapeHtml(company)}</b> account is ready. Confirm this email to activate it — the link is valid for 24 hours. After confirming, sign in with the password your administrator provided.</p>`, "Confirm email & activate account", url, company),
    devLink: url,
  });
}

export async function sendInvitationEmail(opts: { email: string; name?: string; inviterName?: string; acceptUrl: string }): Promise<SendResult> {
  const company = await companyName();
  const first = opts.name ? escapeHtml(opts.name.split(" ")[0]) : "there";
  const invitedBy = opts.inviterName ? `<p>${escapeHtml(opts.inviterName)} invited you to join <b>${escapeHtml(company)}</b>.</p>` : `<p>You've been invited to join <b>${escapeHtml(company)}</b>.</p>`;
  return sendMail({
    to: opts.email,
    subject: `You're invited to ${company}`,
    text: `Hello${opts.name ? ` ${opts.name}` : ""},\n\nYou've been invited to join ${company}. Accept your invitation and choose a password (link valid 7 days):\n${opts.acceptUrl}`,
    html: layout("You're invited 🎉".replace(" 🎉", ""), `<p>Hi ${first},</p>${invitedBy}<p>Click below to accept and create your password. The link is valid for 7 days.</p>`, "Accept invitation", opts.acceptUrl, company),
    devLink: opts.acceptUrl,
  });
}

export interface MeetingMailInfo {
  title: string; startAt: Date | string; endAt: Date | string; timezone?: string;
  meetingType?: string; meetingLink?: string; organizerName?: string; description?: string;
}

export async function sendMeetingEmail(opts: {
  to: string; name: string; action: "invited" | "updated" | "cancelled" | "reminder"; meeting: MeetingMailInfo;
}): Promise<SendResult> {
  const company = await companyName();
  const m = opts.meeting;
  const tz = m.timezone || "Asia/Kolkata";
  const fmt = (d: Date | string, opts2: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-IN", { ...opts2, timeZone: tz }).format(new Date(d));
  const when = `${fmt(m.startAt, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} – ${fmt(m.endAt, { hour: "numeric", minute: "2-digit" })} (${tz.replace("_", " ")})`;
  const providerLabel = m.meetingType === "zoom" ? "Zoom" : m.meetingType === "google-meet" ? "Google Meet" : "Meeting";
  const subjects: Record<string, string> = {
    invited: `Invitation: ${m.title} — ${when}`,
    updated: `Updated: ${m.title} — ${when}`,
    cancelled: `Cancelled: ${m.title}`,
    reminder: `Reminder: ${m.title} starts soon (${when})`,
  };
  const intro: Record<string, string> = {
    invited: `<b>${escapeHtml(m.organizerName ?? "A colleague")}</b> invited you to a meeting.`,
    updated: `<b>${escapeHtml(m.organizerName ?? "The organizer")}</b> updated this meeting — note the new time/details below.`,
    cancelled: `<b>${escapeHtml(m.organizerName ?? "The organizer")}</b> cancelled this meeting.`,
    reminder: `This meeting starts shortly.`,
  };
  const details = `<p><b>${escapeHtml(m.title)}</b></p><p>🗓 ${escapeHtml(when)}<br>📹 ${escapeHtml(providerLabel)}${m.description ? `<br>📝 ${escapeHtml(m.description)}` : ""}</p>`;
  const buttonText = opts.action === "cancelled" ? "Open Company Workspace" : `Join on ${providerLabel}`;
  const buttonUrl = opts.action === "cancelled" || !m.meetingLink ? `${env.frontendUrl}/calendar` : m.meetingLink;
  const first = escapeHtml((opts.name || "there").split(" ")[0]);
  return sendMail({
    to: opts.to,
    subject: subjects[opts.action],
    text: `Hello ${opts.name},\n\n${intro[opts.action].replace(/<[^>]+>/g, "")}\n\n${m.title}\nWhen: ${when}\nWhere: ${providerLabel}${m.meetingLink && opts.action !== "cancelled" ? `\nJoin: ${m.meetingLink}` : ""}\n\nManage it in ${company} Calendar: ${env.frontendUrl}/calendar`,
    html: layout(subjects[opts.action].split(":")[0] + ": " + m.title, `<p>Hi ${first},</p><p>${intro[opts.action]}</p>${details}`, buttonText, buttonUrl, company),
  });
}

export async function sendWelcomeEmail(opts: { email: string; name: string }): Promise<SendResult> {
  const company = await companyName();
  const first = escapeHtml((opts.name || "there").split(" ")[0]);
  const url = `${env.frontendUrl}/login`;
  return sendMail({
    to: opts.email,
    subject: `Welcome to ${company} 🎉`.replace(" 🎉", ""),
    text: `Hello ${opts.name},\n\nWelcome to ${company}! Your email is confirmed and your account is active.\nSign in: ${url}`,
    html: layout("Welcome aboard!", `<p>Hi ${first},</p><p>Your email is confirmed and your <b>${escapeHtml(company)}</b> account is active. You can now sign in to access your tasks, projects, messages and company files.</p>`, "Sign in to your workspace", url, company),
  });
}
