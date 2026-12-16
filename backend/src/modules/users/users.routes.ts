import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { env } from "../../config/env.js";
import { randomToken, sha256 } from "../../lib/auth.js";
import { serializeUser } from "../../lib/context.js";
import { auditFor } from "../../lib/audit.js";
import { badRequest, conflict, forbidden, notFound, ok, paginated, pageParams, asyncHandler } from "../../lib/errors.js";
import { hasPermission, isSuperAdmin, type AuthUserContext } from "../../lib/permissions.js";
import { notify, notifyMany } from "../../lib/notify.js";
import { authenticate, requirePermission } from "../../middleware/auth.js";
import { EmailVerificationToken, EmployeeProfile, Invitation, Session, User, USER_STATUSES } from "../../models/User.js";
import { sendEmailVerification, sendInvitationEmail } from "../../lib/mail.js";
import { Role } from "../../models/Role.js";
import { Department } from "../../models/Organization.js";
import { AuditLog } from "../../models/System.js";
import { Project } from "../../models/Work.js";
import { Task, TaskActivity } from "../../models/Work.js";
import { getStorage } from "../../services/storage/index.js";
import { assertId } from "../../middleware/sanitize.js";

export const uploadAvatar = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

export async function assertCanAssignRole(ctx: AuthUserContext, roleId: string) {
  const role = await Role.findById(roleId).lean();
  if (!role) throw badRequest("Role not found");
  if (!isSuperAdmin(ctx) && role.privilegeLevel >= ctx.privilegeLevel) {
    throw forbidden("You cannot assign a role with equal or higher privilege than your own");
  }
  return role;
}
const employeeCode = () => `EMP-${Date.now().toString(36).toUpperCase().slice(-6)}`;

const createSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128).optional(),
  invite: z.boolean().optional(),
  fullName: z.string().min(1).max(120),
  roleId: z.string().min(1),
  departmentId: z.string().optional().nullable(),
  teamId: z.string().optional().nullable(),
  designation: z.string().max(120).optional(),
  designationRef: z.string().optional().nullable(),
  managerId: z.string().optional().nullable(),
  phone: z.string().max(40).optional(),
  joiningDate: z.string().optional(),
  skills: z.array(z.string().max(60)).max(30).optional(),
  bio: z.string().max(2000).optional(),
  timezone: z.string().max(60).optional(),
});

/** Google has no API for OAuth test users (Testing mode): notify Super Admins to add the new email in Google Console. */
async function notifyGoogleTestUserPending(email: string, fullName: string, actorId: string) {
  if (env.googleOauthPublishingStatus === "production") return;
  try {
    const superRole = await Role.findOne({ code: "super_admin" }).select("_id").lean();
    if (!superRole) return;
    const admins = await User.find({ role: superRole._id, status: "active", _id: { $ne: actorId } }).select("_id").lean();
    if (!admins.length) return;
    await notifyMany(admins.map((a) => String(a._id)), {
      type: "google_test_user_pending",
      title: "Add Google test user",
      body: `${fullName} (${email}) joined the workspace — add this email in Google Cloud Console (Google Auth Platform → Audience → Test users) so they can connect Google Calendar/Drive.`,
      actor: actorId, entityType: "user",
    });
  } catch (e) { console.error("[notify] google test user pending failed:", e); }
}

async function createInvitationRecord(email: string, data: any, invitedBy: string) {
  const token = randomToken();
  const inv = await Invitation.create({
    email: email.toLowerCase(), tokenHash: sha256(token), fullName: data.fullName ?? "", role: data.roleId ?? data.role,
    department: data.departmentId ?? data.department ?? null, designation: data.designation ?? "", manager: data.managerId ?? data.manager ?? null,
    invitedBy, expiresAt: new Date(Date.now() + 7 * 86400_000),
  });
  return { invite: inv, token };
}

export const usersRouter = Router();
usersRouter.use(authenticate);

// --- Self avatar ---
usersRouter.post("/me/avatar", requirePermission("users.update"), uploadAvatar.single("avatar"), asyncHandler(async (req, res) => {
  if (!req.file) throw badRequest("No file uploaded");
  if (!req.file.mimetype.startsWith("image/")) throw badRequest("Avatar must be an image");
  const key = `avatars/${req.auth!.id}/${Date.now()}-${req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
  const stored = await getStorage().put(key, req.file.buffer, req.file.mimetype);
  await EmployeeProfile.updateOne({ user: req.auth!.id }, { avatarUrl: `/api/employees/${req.auth!.id}/avatar`, avatarStorageKey: stored.key });
  ok(res, { user: await serializeUser(req.auth!.id) });
}));
usersRouter.get("/:id/avatar", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "employee id");
  const profile = await EmployeeProfile.findOne({ user: id }).lean();
  if (!profile?.avatarStorageKey) throw notFound("No avatar");
  if (profile.avatarUrl && !profile.avatarUrl.startsWith("/api/")) return res.redirect(profile.avatarUrl);
  const buf = await getStorage().get(profile.avatarStorageKey);
  res.setHeader("Content-Type", "image/*");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.send(buf);
}));

// --- List ---
usersRouter.get("/", asyncHandler(async (req, res) => {
  const fullView = hasPermission(req.auth!, "users.view");
  const { page, limit, skip } = pageParams(req);
  const userFilter: Record<string, unknown> = {};
  if (req.query.status && (USER_STATUSES as readonly string[]).includes(String(req.query.status))) userFilter.status = req.query.status;
  if (req.query.role) userFilter.role = assertId(req.query.role, "role id");
  const profileFilter: Record<string, unknown> = {};
  if (req.query.department) profileFilter.department = assertId(req.query.department, "department id");
  const search = String(req.query.search ?? "").trim();
  const needsProfileFilter = Object.keys(profileFilter).length > 0 || search;
  let allowedUserIds: string[] | null = null;
  if (needsProfileFilter) {
    const pf: Record<string, unknown> = { ...profileFilter };
    if (search) pf.$or = [{ fullName: new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") }, { skills: new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") }];
    const profiles = await EmployeeProfile.find(pf).select("user").lean();
    allowedUserIds = profiles.map((p) => String(p.user));
    if (!allowedUserIds.length) return paginated(res, [], 0, page, limit);
  }
  if (allowedUserIds) userFilter._id = { $in: allowedUserIds };
  // Email search without profile match:
  if (search && !allowedUserIds?.length) userFilter.email = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const [total, users] = await Promise.all([
    User.countDocuments(userFilter),
    User.find(userFilter).sort({ createdAt: 1 }).skip(skip).limit(limit).lean(),
  ]);
  if (!fullView) {
    // Basic directory for employees without users.view: name/email/designation/department only.
    const profiles = await EmployeeProfile.find({ user: { $in: users.map((u) => u._id) } }).populate("department", "name").lean();
    const pmap = new Map(profiles.map((p) => [String(p.user), p]));
    const items = users.filter((u) => u.status === "active").map((u) => {
      const p = pmap.get(String(u._id));
      return {
        id: String(u._id), email: u.email, fullName: p?.fullName ?? u.email.split("@")[0], name: p?.fullName ?? u.email.split("@")[0],
        status: u.status, avatarUrl: p?.avatarUrl ?? "", role: null, permissions: [] as string[],
        profile: p ? { id: String(p._id), department: p.department, team: p.team ?? null, designation: p.designation ?? "", manager: p.manager ?? null, skills: [] as string[], bio: "", timezone: p.timezone ?? "", phone: "", joiningDate: p.joiningDate ?? null, employeeCode: "" } : null,
        directoryOnly: true,
      };
    });
    return paginated(res, items, items.length, page, limit);
  }
  const items = await Promise.all(users.map((u) => serializeUser(String(u._id))));
  paginated(res, items, total, page, limit);
}));

// --- Create / invite employee ---
usersRouter.post("/", requirePermission("users.create"), asyncHandler(async (req, res) => {
  const data = createSchema.parse(req.body);
  const existing = await User.findOne({ email: data.email.toLowerCase() }).lean();
  if (existing) throw conflict("An employee with this email already exists");
  const role = await assertCanAssignRole(req.auth!, data.roleId);
  if (!data.password && !data.invite) throw badRequest("Provide a temporary password or set invite=true");
  const { hashPassword: hp } = await import("../../lib/auth.js");
  const user = await User.create({
    email: data.email.toLowerCase(), role: role._id,
    passwordHash: data.password ? await hp(data.password) : undefined,
    // Password-created accounts must confirm their email before first sign-in;
    // invite-created accounts activate when the invite is accepted.
    status: "invited",
  });
  try {
    await EmployeeProfile.create({
      user: user._id, fullName: data.fullName, employeeCode: employeeCode(),
      department: data.departmentId ?? undefined, team: data.teamId ?? undefined,
      designation: data.designation ?? "", designationRef: data.designationRef ?? undefined,
      manager: data.managerId ?? undefined, phone: data.phone ?? "", skills: data.skills ?? [],
      bio: data.bio ?? "", timezone: data.timezone ?? "Asia/Kolkata",
      joiningDate: data.joiningDate ? new Date(data.joiningDate) : new Date(),
    });
  } catch (e) {
    await User.deleteOne({ _id: user._id });
    throw e;
  }
  let inviteToken: string | null = null;
  let verificationToken: string | null = null;
  let emailed = false;
  const inviterProfile = await EmployeeProfile.findOne({ user: req.auth!.id }).select("fullName").lean();
  if (data.invite && !data.password) {
    const created = await createInvitationRecord(data.email, { ...data, role: role._id }, req.auth!.id);
    inviteToken = created.token;
    const acceptUrl = `${env.frontendUrl}/accept-invite?token=${inviteToken}`;
    emailed = (await sendInvitationEmail({ email: data.email.toLowerCase(), name: data.fullName, inviterName: inviterProfile?.fullName, acceptUrl })).sent;
    if (!env.isProd) console.log(`[dev] invite for ${data.email}: ${acceptUrl}`);
  } else if (data.password) {
    verificationToken = randomToken();
    await EmailVerificationToken.create({ user: user._id, tokenHash: sha256(verificationToken), expiresAt: new Date(Date.now() + 24 * 3600_000) });
    emailed = (await sendEmailVerification({ email: data.email.toLowerCase(), name: data.fullName, token: verificationToken })).sent;
  }
  await auditFor(req, data.invite && !data.password ? "employee.invited" : "employee.created", "User", user._id, { email: data.email, role: role.code });
  await notifyGoogleTestUserPending(data.email.toLowerCase(), data.fullName, req.auth!.id);
  ok(res, {
    user: await serializeUser(String(user._id)),
    inviteToken,
    verificationRequired: !!data.password,
    // Admin-visible fallback link (same trust level as inviteToken): share manually if email wasn't sent.
    verificationUrl: verificationToken ? `${env.frontendUrl}/verify-email?token=${verificationToken}` : null,
    emailed,
  }, 201);
}));

// --- Invitations ---
usersRouter.get("/invitations/list", requirePermission("users.invite", "users.view"), asyncHandler(async (_req, res) => {
  const items = await Invitation.find().sort({ createdAt: -1 }).limit(100).lean();
  ok(res, items.map((i) => ({ id: String(i._id), email: i.email, fullName: i.fullName, status: i.status, expiresAt: i.expiresAt, createdAt: i.createdAt })));
}));
usersRouter.post("/invitations", requirePermission("users.invite"), asyncHandler(async (req, res) => {
  const data = createSchema.omit({ password: true }).extend({ invite: z.boolean().optional() }).parse(req.body);
  const role = await assertCanAssignRole(req.auth!, data.roleId);
  const existing = await User.findOne({ email: data.email.toLowerCase() }).lean();
  if (existing && existing.status !== "invited") throw conflict("Employee already exists");
  const { invite, token } = await createInvitationRecord(data.email, { ...data, role: role._id }, req.auth!.id);
  const acceptUrl = `${env.frontendUrl}/accept-invite?token=${token}`;
  const inviterProfile = await EmployeeProfile.findOne({ user: req.auth!.id }).select("fullName").lean();
  const emailed = (await sendInvitationEmail({ email: data.email.toLowerCase(), name: data.fullName, inviterName: inviterProfile?.fullName, acceptUrl })).sent;
  await auditFor(req, "employee.invited", "Invitation", invite._id, { email: data.email, emailed });
  await notifyGoogleTestUserPending(data.email.toLowerCase(), data.fullName, req.auth!.id);
  ok(res, { invitationId: String(invite._id), inviteToken: token, expiresAt: invite.expiresAt, acceptUrl, emailed }, 201);
}));
usersRouter.delete("/invitations/:id", requirePermission("users.invite"), asyncHandler(async (req, res) => {
  const inv = await Invitation.findOneAndUpdate({ _id: assertId(req.params.id, "invitation id"), status: "pending" }, { status: "revoked" });
  if (!inv) throw notFound("Pending invitation not found");
  await auditFor(req, "employee.invitation_revoked", "Invitation", inv._id, {});
  ok(res, { revoked: true });
}));

// --- Get one ---
usersRouter.get("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "employee id");
  const isSelf = req.auth!.id === id;
  if (!isSelf && !hasPermission(req.auth!, "users.view")) throw forbidden();
  const user = await serializeUser(id);
  if (!user) throw notFound("Employee not found");
  ok(res, { user });
}));

// --- Update ---
const updateSchema = z.object({
  fullName: z.string().min(1).max(120).optional(), phone: z.string().max(40).optional(),
  avatarUrl: z.string().max(500).optional(), skills: z.array(z.string().max(60)).max(30).optional(),
  bio: z.string().max(2000).optional(), timezone: z.string().max(60).optional(),
  email: z.string().email().optional(), roleId: z.string().optional(),
  departmentId: z.string().optional().nullable(), teamId: z.string().optional().nullable(),
  designation: z.string().max(120).optional(), designationRef: z.string().optional().nullable(),
  managerId: z.string().optional().nullable(), joiningDate: z.string().optional(), employeeCode: z.string().max(40).optional(),
}).strict();
usersRouter.patch("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "employee id");
  const isSelf = req.auth!.id === id;
  const isAdmin = hasPermission(req.auth!, "users.update");
  if (!isSelf && !isAdmin) throw forbidden();
  const data = updateSchema.parse(req.body);
  const privileged = ["email", "roleId", "departmentId", "teamId", "designationRef", "managerId", "joiningDate", "employeeCode"] as const;
  if (!isAdmin && privileged.some((k) => data[k] !== undefined)) throw forbidden("Only administrators can change organizational fields");
  if (data.roleId) await assertCanAssignRole(req.auth!, data.roleId);
  // Prevent self role escalation explicitly.
  if (isSelf && data.roleId && data.roleId !== req.auth!.roleId) throw forbidden("You cannot change your own role");
  const existing = await User.findById(id).lean();
  if (!existing) throw notFound("Employee not found");
  if (data.email && data.email.toLowerCase() !== existing.email) {
    const dup = await User.findOne({ email: data.email.toLowerCase() }).lean();
    if (dup) throw conflict("Email already in use");
    await User.updateOne({ _id: id }, { email: data.email.toLowerCase() });
  }
  if (data.roleId) await User.updateOne({ _id: id }, { role: data.roleId });
  const profile: Record<string, unknown> = {};
  if (data.fullName !== undefined) profile.fullName = data.fullName;
  if (data.phone !== undefined) profile.phone = data.phone;
  if (data.avatarUrl !== undefined) profile.avatarUrl = data.avatarUrl;
  if (data.skills !== undefined) profile.skills = data.skills;
  if (data.bio !== undefined) profile.bio = data.bio;
  if (data.timezone !== undefined) profile.timezone = data.timezone;
  if (isAdmin) {
    if (data.departmentId !== undefined) profile.department = data.departmentId;
    if (data.teamId !== undefined) profile.team = data.teamId;
    if (data.designation !== undefined) profile.designation = data.designation;
    if (data.designationRef !== undefined) profile.designationRef = data.designationRef;
    if (data.managerId !== undefined) profile.manager = data.managerId;
    if (data.employeeCode !== undefined) profile.employeeCode = data.employeeCode;
    if (data.joiningDate !== undefined) profile.joiningDate = new Date(data.joiningDate);
  }
  if (Object.keys(profile).length) await EmployeeProfile.updateOne({ user: id }, profile, { upsert: true });
  await auditFor(req, "employee.updated", "User", id, { fields: Object.keys(data) });
  ok(res, { user: await serializeUser(id) });
}));

// --- Status transitions (suspend / deactivate / reactivate) ---
const statusMap: Record<string, string[]> = {
  active: ["suspended", "deactivated", "archived"],
  invited: ["deactivated", "archived", "active"],
  suspended: ["active", "deactivated", "archived"],
  deactivated: ["active", "archived"],
  archived: ["deactivated"],
};
usersRouter.patch("/:id/status", requirePermission("users.deactivate"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "employee id");
  if (id === req.auth!.id) throw badRequest("You cannot change your own account status");
  const { status, reassignTo } = z.object({ status: z.enum(USER_STATUSES), reassignTo: z.string().optional() }).parse(req.body);
  const target = await User.findById(id).lean();
  if (!target) throw notFound("Employee not found");
  const targetRole = await Role.findById(target.role).lean();
  if (targetRole && !isSuperAdmin(req.auth!) && targetRole.privilegeLevel >= req.auth!.privilegeLevel) throw forbidden("Cannot change status of a more privileged account");
  if (!statusMap[target.status]?.includes(status)) throw badRequest(`Cannot move from ${target.status} to ${status}`);
  await User.updateOne({ _id: id }, { status });
  if (["suspended", "deactivated", "archived"].includes(status)) {
    await Session.updateMany({ user: id, revokedAt: null }, { revokedAt: new Date() });
  }
  let reassigned = 0;
  if (status === "deactivated" || status === "archived") {
    const profile = await EmployeeProfile.findOne({ user: id }).lean();
    const substitute = reassignTo ?? (profile?.manager ? String(profile.manager) : null);
    if (substitute && assertId(substitute) !== id) {
      const open = await Task.find({ assignees: id, status: { $nin: ["completed", "cancelled"] }, deletedAt: null }).lean();
      for (const t of open) {
        const next = [...new Set([...t.assignees.map(String).filter((a) => a !== id), substitute])];
        await Task.updateOne({ _id: t._id }, { assignees: next });
        await TaskActivity.create({ task: t._id, actor: req.auth!.id, action: "reassigned", details: { from: id, to: substitute, reason: "employee_left" } });
        reassigned++;
      }
      await Project.updateMany({ owner: id }, { owner: substitute });
      await Project.updateMany({ manager: id }, { manager: substitute });
      await notify(substitute, { type: "task_assigned", title: "Tasks reassigned to you", body: `${reassigned} task(s) were reassigned after a teammate left.`, actor: req.auth!.id, entityType: "task", prefKey: "taskAssigned" });
    }
  }
  await auditFor(req, `employee.status_${status}`, "User", id, { from: target.status, reassignedTasks: reassigned });
  ok(res, { user: await serializeUser(id), reassignedTasks: reassigned });
}));

// --- Activity ---
usersRouter.get("/:id/activity", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "employee id");
  if (req.auth!.id !== id && !hasPermission(req.auth!, "users.view")) throw forbidden();
  const [auditLogs, taskActs] = await Promise.all([
    AuditLog.find({ actor: id }).sort({ createdAt: -1 }).limit(50).lean(),
    TaskActivity.find({ actor: id }).sort({ createdAt: -1 }).limit(50).lean(),
  ]);
  ok(res, {
    audit: auditLogs.map((a) => ({ id: String(a._id), action: a.action, entityType: a.entityType, entityId: a.entityId, createdAt: a.createdAt })),
    taskActivity: taskActs.map((a) => ({ id: String(a._id), task: String(a.task), action: a.action, details: a.details, createdAt: a.createdAt })),
  });
}));
