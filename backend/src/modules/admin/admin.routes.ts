import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { auditFor } from "../../lib/audit.js";
import { badRequest, notFound, ok, paginated, pageParams, asyncHandler } from "../../lib/errors.js";
import { userSummaryMap, withSummary } from "../../lib/userSummary.js";
import { authenticate, requirePermission } from "../../middleware/auth.js";
import { assertId } from "../../middleware/sanitize.js";
import { AuditLog, CompanySettings, Integration } from "../../models/System.js";
import { User, Invitation, EmployeeProfile } from "../../models/User.js";
import { Department } from "../../models/Organization.js";
import { Project, Task } from "../../models/Work.js";
import { FileRecord } from "../../models/Storage.js";
import { getStorage } from "../../services/storage/index.js";
import { isMailConfigured, verifySmtp } from "../../lib/mail.js";

export const adminRouter = Router();
adminRouter.use(authenticate);

adminRouter.get("/overview", requirePermission("users.view", "reports.view", "audit.view"), asyncHandler(async (_req, res) => {
  const now = new Date();
  const [employees, active, suspended, invited, pendingInvites, departments, projectsByStatus, overdue, storageAgg, fileCount, recentAuditRaw, rolesAgg] = await Promise.all([
    User.countDocuments({}), User.countDocuments({ status: "active" }), User.countDocuments({ status: "suspended" }),
    User.countDocuments({ status: "invited" }), Invitation.countDocuments({ status: "pending", expiresAt: { $gt: now } }),
    Department.countDocuments({ archivedAt: null }),
    Project.aggregate([{ $match: { archivedAt: null } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
    Task.countDocuments({ dueDate: { $lt: now }, status: { $nin: ["completed", "cancelled"] }, deletedAt: null }),
    FileRecord.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: null, total: { $sum: "$size" } } }]),
    FileRecord.countDocuments({ deletedAt: null }),
    AuditLog.find().sort({ createdAt: -1 }).limit(10).lean(),
    User.aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }]),
  ]);
  const summaries = await userSummaryMap(recentAuditRaw.map((a) => a.actor && String(a.actor)));
  const settings = await CompanySettings.findOne({ key: "company" }).lean();
  const profiles = await EmployeeProfile.find().select("department").lean();
  const deptIds = [...new Set(profiles.map((p) => p.department && String(p.department)).filter(Boolean))] as string[];
  const depts = deptIds.length ? await Department.find({ _id: { $in: deptIds } }).select("name").lean() : [];
  const cmap = new Map<string, number>();
  for (const p of profiles) if (p.department) cmap.set(String(p.department), (cmap.get(String(p.department)) ?? 0) + 1);
  ok(res, {
    employees: { total: employees, active, suspended, invited },
    pendingInvitations: pendingInvites,
    departments: departments,
    departmentBreakdown: depts.map((d: any) => ({ id: String(d._id), name: d.name, employees: cmap.get(String(d._id)) ?? 0 })),
    projectsByStatus: Object.fromEntries(projectsByStatus.map((r: any) => [r._id, r.count])),
    overdueTasks: overdue,
    storageUsedBytes: storageAgg[0]?.total ?? 0,
    storageQuotaBytes: settings?.storageQuotaBytes ?? 0,
    fileCount,
    rolesInUse: rolesAgg.length,
    recentAudit: recentAuditRaw.map((a) => ({ id: String(a._id), action: a.action, actor: a.actor ? withSummary(a.actor, summaries) : null, entityType: a.entityType, entityId: a.entityId, createdAt: a.createdAt })),
  });
}));

adminRouter.get("/audit-logs", requirePermission("audit.view"), asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req);
  const filter: Record<string, unknown> = {};
  if (req.query.action) filter.action = new RegExp(String(req.query.action).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  if (req.query.entityType) filter.entityType = req.query.entityType;
  if (req.query.entityId) filter.entityId = String(req.query.entityId);
  if (req.query.actor) filter.actor = assertId(req.query.actor, "actor id");
  if (req.query.search) filter.actorEmail = new RegExp(String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const [total, docs] = await Promise.all([AuditLog.countDocuments(filter), AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean()]);
  const summaries = await userSummaryMap(docs.map((d) => d.actor && String(d.actor)));
  paginated(res, docs.map((d) => ({
    id: String(d._id), action: d.action, actor: d.actor ? withSummary(d.actor, summaries) : { id: "", fullName: d.actorEmail || "System" },
    actorEmail: d.actorEmail, entityType: d.entityType, entityId: d.entityId, metadata: d.metadata, ip: d.ip, createdAt: d.createdAt,
  })), total, page, limit);
}));

const settingsSchema = z.object({
  companyName: z.string().min(1).max(120).optional(), logoUrl: z.string().max(1000).optional(),
  supportEmail: z.string().max(200).optional(), uploadMaxMb: z.number().int().min(1).max(500).optional(),
  storageQuotaBytes: z.number().int().min(0).optional(), messageEditWindowMinutes: z.number().int().min(0).max(1440).optional(),
  allowGoogleLogin: z.boolean().optional(), requireInviteApproval: z.boolean().optional(),
  fileRetentionDays: z.number().int().min(1).max(3650).optional(),
  googleTestUsersConfirmed: z.array(z.string().email().max(255)).max(500).optional(),
});
export async function getSettings() {
  let s = await CompanySettings.findOne({ key: "company" }).lean();
  if (!s) {
    const created = await CompanySettings.create({ key: "company", uploadMaxMb: env.maxFileMb });
    s = created.toObject();
  }
  return s;
}
const serSettings = (s: any) => ({
  companyName: s.companyName, logoUrl: s.logoUrl ?? "", supportEmail: s.supportEmail ?? "",
  uploadMaxMb: s.uploadMaxMb, storageQuotaBytes: s.storageQuotaBytes ?? 0,
  messageEditWindowMinutes: s.messageEditWindowMinutes ?? 15,
  allowGoogleLogin: s.allowGoogleLogin ?? true, requireInviteApproval: !!s.requireInviteApproval,
  fileRetentionDays: s.fileRetentionDays ?? 30, googleTestUsersConfirmed: s.googleTestUsersConfirmed ?? [],
  googleOauthPublishingStatus: env.googleOauthPublishingStatus, updatedAt: s.updatedAt,
});
adminRouter.get("/settings", requirePermission("settings.manage"), asyncHandler(async (_req, res) => {
  ok(res, { settings: serSettings(await getSettings()) });
}));
adminRouter.patch("/settings", requirePermission("settings.manage"), asyncHandler(async (req, res) => {
  const data = settingsSchema.parse(req.body);
  await getSettings();
  await CompanySettings.updateOne({ key: "company" }, { ...data, updatedAt: new Date() });
  await auditFor(req, "settings.updated", "CompanySettings", "company", { fields: Object.keys(data) });
  ok(res, { settings: serSettings(await CompanySettings.findOne({ key: "company" }).lean()) });
}));

adminRouter.get("/integrations", requirePermission("settings.manage"), asyncHandler(async (_req, res) => {
  const stored = await Integration.find().lean();
  const smap = new Map(stored.map((i) => [i.provider, i]));
  const storage = getStorage();
  const health = await storage.health().catch(() => ({ ok: false, message: "unavailable" }));
  const list = [
    { provider: "storage_local", label: "Local storage", enabled: env.storageProvider === "local", configured: true, status: health.ok ? "healthy" : "error", detail: `Path: ${env.storageLocalPath}` },
    { provider: "storage_s3", label: "S3 / Cloudflare R2 storage", enabled: env.storageProvider === "s3" || env.storageProvider === "r2", configured: !!env.s3.bucket, status: env.s3.bucket ? (env.storageProvider === "s3" ? (health.ok ? "healthy" : "error") : "configured") : "not_configured", detail: env.s3.bucket ? `Bucket: ${env.s3.bucket}` : "Set S3_BUCKET + STORAGE_PROVIDER=s3" },
    { provider: "storage_nextcloud", label: "Nextcloud storage", enabled: env.storageProvider === "nextcloud", configured: !!env.nextcloud.baseUrl, status: env.nextcloud.baseUrl ? "configured" : "not_configured", detail: env.nextcloud.baseUrl || "Set NEXTCLOUD_BASE_URL" },
    { provider: "google_oauth", label: "Google OAuth (login only)", enabled: !!env.googleClientId, configured: !!env.googleClientId, status: env.googleClientId ? "configured" : "not_configured", detail: "Authenticates employees only — never used for file ownership" },
    { provider: "smtp", label: "Email notifications (Brevo API / SMTP)", enabled: isMailConfigured(), configured: isMailConfigured(), status: isMailConfigured() ? "configured" : "not_configured", detail: env.brevoApiKey ? "Brevo API over HTTPS (api.brevo.com) — works on Render free where SMTP ports are blocked" : env.smtp.host ? `${env.smtp.host}:${env.smtp.port}` : "Set BREVO_API_KEY (recommended) or SMTP_HOST to enable email" },
  ];
  ok(res, list.map((i) => ({ ...i, storedStatus: smap.get(i.provider)?.status ?? null })));
}));
adminRouter.post("/integrations/:provider/test", requirePermission("settings.manage"), asyncHandler(async (req, res) => {
  const provider = req.params.provider;
  if (provider.startsWith("storage")) {
    const s = getStorage();
    const h = await s.health();
    if (!h.ok) throw badRequest(`Storage check failed: ${(h as any).message ?? "unknown"}`);
    return ok(res, { provider: s.name, healthy: true, usage: await s.usage() });
  }
  if (provider === "smtp") {
    if (!isMailConfigured()) throw badRequest("Mail is not configured (set BREVO_API_KEY or SMTP_HOST/PORT/USER/PASS/FROM)");
    try {
      await verifySmtp();
    } catch (e) {
      // Surface Brevo/SMTP's reason (e.g. 535 auth failed, 525 unauthorized IP) instead of a generic 500.
      throw badRequest(`SMTP check failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return ok(res, { provider: "smtp", healthy: true });
  }
  if (provider === "google_oauth") {
    if (!env.googleClientId) throw badRequest("Google OAuth is not configured (GOOGLE_CLIENT_ID)");
    return ok(res, { provider, healthy: true, message: "Client ID configured; token verification happens at login" });
  }
  throw notFound("Unknown integration");
}));
