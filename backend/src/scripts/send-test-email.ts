import { isMailConfigured, sendMail, verifySmtp } from "../lib/mail.js";
import { CompanySettings } from "../models/System.js";
import { connectDb, disconnectDb } from "../config/database.js";

/**
 * Verify SMTP credentials and send a test email.
 * Usage: npm run test-email -- you@example.com
 * Recipient defaults to SEED_ADMIN_EMAIL from the environment.
 */
async function main() {
  const to = process.argv[2] || process.env.SEED_ADMIN_EMAIL || "";
  if (!to) { console.error("Usage: npm run test-email -- you@example.com"); process.exit(1); }
  if (!isMailConfigured()) {
    console.error("SMTP is not configured. Set SMTP_HOST/PORT/USER/PASS/FROM in backend/.env (see docs/EMAIL.md).");
    process.exit(1);
  }
  console.log("[test-email] verifying SMTP connection…");
  await verifySmtp();
  console.log("[test-email] SMTP connection OK. Sending test email…");
  await connectDb().catch(() => undefined); // for company name in templates; optional
  const settings = await CompanySettings.findOne({ key: "company" }).select("companyName").lean().catch(() => null);
  const company = settings?.companyName ?? "Company Workspace";
  const result = await sendMail({
    to,
    subject: `Test email from ${company}`,
    text: `Hello,\n\nThis is a test email from your ${company} workspace.\nSMTP is configured correctly — password resets, invitations and confirmation emails will now be delivered.\n\n— ${company}`,
    html: `<div style="font-family:Inter,system-ui,sans-serif;padding:24px;color:#141b24"><h2>✅ Email is working</h2><p>This is a test email from <b>${company}</b>.</p><p style="color:#3c4a5c">SMTP is configured correctly — password resets, invitations and confirmation emails will now be delivered.</p></div>`,
  });
  await disconnectDb().catch(() => undefined);
  if (result.sent) {
    console.log(`[test-email] sent successfully to ${to} — check inbox (and spam folder)`);
  } else {
    console.error(`[test-email] FAILED: ${result.error}`);
    console.error("[test-email] common causes: sender email not verified in Brevo, wrong SMTP key/login pair, or wrong port/encryption.");
    process.exit(2);
  }
}
main().catch(async (e) => { console.error("[test-email] error:", e instanceof Error ? e.message : e); await disconnectDb().catch(() => undefined); process.exit(1); });
