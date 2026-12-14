import { Router } from "express";
import { z } from "zod";
import { auditFor } from "../../lib/audit.js";
import { accessibleProjectIds, canViewProject, projectMember } from "../../lib/access.js";
import { escapeRegex } from "../../lib/access.js";
import { badRequest, forbidden, notFound, ok, paginated, pageParams, asyncHandler } from "../../lib/errors.js";
import { notify } from "../../lib/notify.js";
import { hasPermission, isAdminLike, type AuthUserContext } from "../../lib/permissions.js";
import { userSummaryMap, withSummary } from "../../lib/userSummary.js";
import { authenticate, requirePermission } from "../../middleware/auth.js";
import { assertId } from "../../middleware/sanitize.js";
import { Milestone, Project, ProjectMember, Task, PROJECT_STATUSES } from "../../models/Work.js";
import { Channel } from "../../models/Communication.js";
import { AuditLog } from "../../models/System.js";
import { Folder } from "../../models/Storage.js";

const oid = (v: unknown) => (v ? String((v as any)._id ?? v) : "");

async function progressFor(projectIds: string[]) {
  if (!projectIds.length) return new Map<string, number>();
  const rows = await Task.aggregate([
    { $match: { project: { $in: projectIds }, deletedAt: null } },
    { $group: { _id: "$project", total: { $sum: 1 }, done: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } } } },
  ]);
  return new Map(rows.map((r: any) => [String(r._id), r.total ? Math.round((r.done / r.total) * 100) : 0]));
}

export async function serializeProject(p: any, progress = 0, memberCount = 0) {
  const summaries = await userSummaryMap([oid(p.owner), oid(p.manager), oid(p.createdBy)]);
  return {
    id: String(p._id), name: p.name, code: p.code ?? "", description: p.description ?? "",
    owner: withSummary(p.owner, summaries), manager: p.manager ? withSummary(p.manager, summaries) : null,
    department: p.department ? String(p.department._id ?? p.department) : null,
    status: p.status, priority: p.priority, visibility: p.visibility,
    startDate: p.startDate ?? null, targetDate: p.targetDate ?? null, tags: p.tags ?? [],
    progress, memberCount, createdBy: withSummary(p.createdBy, summaries), createdAt: p.createdAt, updatedAt: p.updatedAt,
  };
}
export async function serializeProjects(list: any[]) {
  const ids = list.map((p) => String(p._id));
  const [prog, counts] = await Promise.all([
    progressFor(ids),
    ProjectMember.aggregate([{ $match: { project: { $in: ids } } }, { $group: { _id: "$project", count: { $sum: 1 } } }]),
  ]);
  const cmap = new Map(counts.map((c: any) => [String(c._id), c.count]));
  return Promise.all(list.map((p) => serializeProject(p, prog.get(String(p._id)) ?? 0, cmap.get(String(p._id)) ?? 0)));
}

async function requireViewable(ctx: AuthUserContext, project: any) {
  if (!(await canViewProject(ctx, project))) throw forbidden("Project not accessible");
}
async function canEdit(ctx: AuthUserContext, project: any): Promise<boolean> {
  if (isAdminLike(ctx)) return true;
  if (oid(project.owner) === ctx.id || oid(project.manager) === ctx.id) return true;
  const m = await projectMember(String(project._id), ctx.id);
  if (m && ["owner", "manager"].includes(m.role)) return true;
  return hasPermission(ctx, "projects.update") && ctx.roleCode === "department_head";
}
async function canManageMembers(ctx: AuthUserContext, project: any): Promise<boolean> {
  if (isAdminLike(ctx) || hasPermission(ctx, "projects.manage_members")) return true;
  if (oid(project.owner) === ctx.id) return true;
  const m = await projectMember(String(project._id), ctx.id);
  return !!m && ["owner", "manager"].includes(m.role);
}

const projectSchema = z.object({
  name: z.string().min(1).max(200), code: z.string().max(30).optional(),
  description: z.string().max(10000).optional(), manager: z.string().optional().nullable(),
  department: z.string().optional().nullable(), status: z.enum(PROJECT_STATUSES).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  visibility: z.enum(["private", "department", "company"]).optional(),
  startDate: z.string().optional(), targetDate: z.string().optional(),
  tags: z.array(z.string().max(60)).max(20).optional(),
  members: z.array(z.object({ userId: z.string(), role: z.enum(["manager", "member", "viewer"]).optional() })).max(100).optional(),
});

export const projectsRouter = Router();
projectsRouter.use(authenticate);

projectsRouter.get("/", requirePermission("projects.view"), asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req);
  const filter: Record<string, unknown> = { archivedAt: null };
  const visible = await accessibleProjectIds(req.auth!);
  const ors: Record<string, unknown>[] = [];
  if (visible === null) {
    // admins: all, still allow private
  } else if (req.auth!.roleCode !== "guest") {
    ors.push({ visibility: "company" });
    if (visible.length) ors.push({ _id: { $in: visible } });
  } else if (visible.length) {
    ors.push({ _id: { $in: visible } });
  }
  if (ors.length) filter.$or = ors;
  if (req.query.mine === "true") {
    const mine = await ProjectMember.find({ user: req.auth!.id }).select("project").lean();
    filter._id = { $in: mine.map((m) => m.project) };
    delete filter.$or;
  }
  if (req.query.status) filter.status = req.query.status;
  if (req.query.department) filter.department = assertId(req.query.department, "department id");
  if (req.query.search) filter.name = new RegExp(escapeRegex(String(req.query.search)), "i");
  const [total, docs] = await Promise.all([Project.countDocuments(filter), Project.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit).lean()]);
  paginated(res, await serializeProjects(docs), total, page, limit);
}));

projectsRouter.post("/", requirePermission("projects.create"), asyncHandler(async (req, res) => {
  const data = projectSchema.parse(req.body);
  const code = (data.code ?? `PRJ-${Date.now().toString(36).toUpperCase().slice(-5)}`).toUpperCase();
  if (await Project.findOne({ code }).lean()) throw badRequest("Project code already exists");
  const project = await Project.create({
    name: data.name, code, description: data.description ?? "", owner: req.auth!.id,
    manager: data.manager ?? undefined, department: data.department ?? undefined,
    status: data.status ?? "planning", priority: data.priority ?? "medium", visibility: data.visibility ?? "private",
    startDate: data.startDate ? new Date(data.startDate) : undefined, targetDate: data.targetDate ? new Date(data.targetDate) : undefined,
    tags: data.tags ?? [], createdBy: req.auth!.id,
  });
  await ProjectMember.create({ project: project._id, user: req.auth!.id, role: "owner", addedBy: req.auth!.id });
  if (data.manager && data.manager !== req.auth!.id) await ProjectMember.create({ project: project._id, user: data.manager, role: "manager", addedBy: req.auth!.id }).catch(() => undefined);
  for (const m of data.members ?? []) {
    if (m.userId === req.auth!.id) continue;
    await ProjectMember.create({ project: project._id, user: m.userId, role: m.role ?? "member", addedBy: req.auth!.id }).catch(() => undefined);
    await notify(m.userId, { type: "project_invite", title: `Added to project ${project.name}`, actor: req.auth!.id, entityType: "project", entityId: project._id });
  }
  // Dedicated project folder (non-fatal if storage fails later; folder is metadata-only)
  await Folder.create({ name: project.name, parent: null, createdBy: req.auth!.id, project: project._id, visibility: "project" }).catch(() => undefined);
  await auditFor(req, "project.created", "Project", project._id, { code });
  ok(res, { project: await serializeProject(project.toObject()) }, 201);
}));

projectsRouter.get("/:id", requirePermission("projects.view"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "project id");
  const project = await Project.findById(id).lean();
  if (!project || project.archivedAt) throw notFound("Project not found");
  await requireViewable(req.auth!, project);
  const [members, milestones, channels, taskCounts] = await Promise.all([
    ProjectMember.find({ project: id }).lean(),
    Milestone.find({ project: id }).sort({ dueDate: 1 }).lean(),
    Channel.find({ project: id, archivedAt: null }).lean(),
    Task.aggregate([{ $match: { project: project._id, deletedAt: null } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
  ]);
  const summaries = await userSummaryMap(members.map((m) => String(m.user)));
  const progress = await progressFor([id]);
  ok(res, {
    project: await serializeProject(project, progress.get(id) ?? 0, members.length),
    members: members.map((m) => ({ id: String(m._id), user: withSummary(m.user, summaries), role: m.role, joinedAt: m.createdAt })),
    milestones: milestones.map((m: any) => ({ id: String(m._id), title: m.title, description: m.description, dueDate: m.dueDate ?? null, status: m.status, completedAt: m.completedAt ?? null })),
    channels: channels.map((c: any) => ({ id: String(c._id), name: c.name, type: c.type })),
    taskCounts: Object.fromEntries(taskCounts.map((c: any) => [c._id, c.count])),
  });
}));

projectsRouter.patch("/:id", requirePermission("projects.update"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "project id");
  const project = await Project.findById(id).lean();
  if (!project) throw notFound("Project not found");
  if (!(await canEdit(req.auth!, project))) throw forbidden("Only the project owner/manager or an administrator can edit this project");
  const data = projectSchema.partial().parse(req.body);
  const update: Record<string, unknown> = { updatedAt: new Date() };
  for (const k of ["name", "description", "priority", "visibility", "tags"] as const) if (data[k] !== undefined) update[k] = data[k];
  if (data.manager !== undefined) update.manager = data.manager;
  if (data.department !== undefined) update.department = data.department;
  if (data.status !== undefined) update.status = data.status;
  if (data.startDate !== undefined) update.startDate = data.startDate ? new Date(data.startDate) : undefined;
  if (data.targetDate !== undefined) update.targetDate = data.targetDate ? new Date(data.targetDate) : undefined;
  if (data.code !== undefined) {
    const code = data.code.toUpperCase();
    const dup = await Project.findOne({ code, _id: { $ne: id } }).lean();
    if (dup) throw badRequest("Project code already exists");
    update.code = code;
  }
  await Project.updateOne({ _id: id }, update);
  await auditFor(req, "project.updated", "Project", id, { fields: Object.keys(data) });
  ok(res, { project: await serializeProject(await Project.findById(id).lean()) });
}));

projectsRouter.delete("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "project id");
  const project = await Project.findById(id).lean();
  if (!project) throw notFound("Project not found");
  const allowed = isAdminLike(req.auth!) || hasPermission(req.auth!, "projects.delete") || oid(project.owner) === req.auth!.id;
  if (!allowed) throw forbidden("Only the project owner or an administrator can archive this project");
  await Project.updateOne({ _id: id }, { status: "archived", archivedAt: new Date() });
  await auditFor(req, "project.archived", "Project", id, {});
  ok(res, { archived: true });
}));

projectsRouter.post("/:id/members", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "project id");
  const project = await Project.findById(id).lean();
  if (!project) throw notFound("Project not found");
  if (!(await canManageMembers(req.auth!, project))) throw forbidden("Only project owner/manager can manage members");
  const { userId, role } = z.object({ userId: z.string(), role: z.enum(["owner", "manager", "member", "viewer"]).default("member") }).parse(req.body);
  const targetId = assertId(userId, "user id");
  const existing = await ProjectMember.findOne({ project: id, user: targetId }).lean();
  if (existing) {
    await ProjectMember.updateOne({ _id: existing._id }, { role });
  } else {
    await ProjectMember.create({ project: id, user: targetId, role, addedBy: req.auth!.id });
  }
  await auditFor(req, "project.member_added", "Project", id, { userId: targetId, role });
  await notify(targetId, { type: "project_invite", title: `Added to project ${project.name}`, actor: req.auth!.id, entityType: "project", entityId: id });
  ok(res, { ok: true }, 201);
}));
projectsRouter.patch("/:id/members/:userId", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "project id");
  const userId = assertId(req.params.userId, "user id");
  const project = await Project.findById(id).lean();
  if (!project || !(await canManageMembers(req.auth!, project))) throw forbidden();
  const { role } = z.object({ role: z.enum(["owner", "manager", "member", "viewer"]) }).parse(req.body);
  await ProjectMember.updateOne({ project: id, user: userId }, { role });
  await auditFor(req, "project.member_role_changed", "Project", id, { userId, role });
  ok(res, { ok: true });
}));
projectsRouter.delete("/:id/members/:userId", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "project id");
  const userId = assertId(req.params.userId, "user id");
  const project = await Project.findById(id).lean();
  if (!project || !(await canManageMembers(req.auth!, project))) throw forbidden();
  if (oid(project.owner) === userId) throw badRequest("Transfer project ownership before removing the owner");
  await ProjectMember.deleteOne({ project: id, user: userId });
  await auditFor(req, "project.member_removed", "Project", id, { userId });
  ok(res, { removed: true });
}));

projectsRouter.post("/:id/milestones", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "project id");
  const project = await Project.findById(id).lean();
  if (!project || !(await canEdit(req.auth!, project))) throw forbidden();
  const data = z.object({ title: z.string().min(1).max(200), description: z.string().max(2000).optional(), dueDate: z.string().optional() }).parse(req.body);
  const m = await Milestone.create({ project: id, title: data.title, description: data.description ?? "", dueDate: data.dueDate ? new Date(data.dueDate) : undefined });
  await auditFor(req, "project.milestone_created", "Milestone", m._id, { project: id });
  ok(res, { milestone: { id: String(m._id), title: m.title, status: m.status, dueDate: m.dueDate ?? null } }, 201);
}));
projectsRouter.patch("/:id/milestones/:milestoneId", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "project id");
  const mid = assertId(req.params.milestoneId, "milestone id");
  const project = await Project.findById(id).lean();
  if (!project || !(await canEdit(req.auth!, project))) throw forbidden();
  const data = z.object({ title: z.string().max(200).optional(), status: z.enum(["pending", "in_progress", "completed", "missed"]).optional(), dueDate: z.string().optional().nullable() }).parse(req.body);
  const update: Record<string, unknown> = {};
  if (data.title !== undefined) update.title = data.title;
  if (data.status !== undefined) { update.status = data.status; update.completedAt = data.status === "completed" ? new Date() : undefined; }
  if (data.dueDate !== undefined) update.dueDate = data.dueDate ? new Date(data.dueDate) : null;
  await Milestone.updateOne({ _id: mid, project: id }, update);
  ok(res, { ok: true });
}));
projectsRouter.delete("/:id/milestones/:milestoneId", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "project id");
  const mid = assertId(req.params.milestoneId, "milestone id");
  const project = await Project.findById(id).lean();
  if (!project || !(await canEdit(req.auth!, project))) throw forbidden();
  await Milestone.deleteOne({ _id: mid, project: id });
  ok(res, { deleted: true });
}));
projectsRouter.get("/:id/activity", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "project id");
  const project = await Project.findById(id).lean();
  if (!project) throw notFound("Project not found");
  await requireViewable(req.auth!, project);
  const logs = await AuditLog.find({ entityType: "Project", entityId: id }).sort({ createdAt: -1 }).limit(50).lean();
  const summaries = await userSummaryMap(logs.map((l) => l.actor && String(l.actor)));
  ok(res, logs.map((l) => ({ id: String(l._id), action: l.action, actor: l.actor ? withSummary(l.actor, summaries) : null, metadata: l.metadata, createdAt: l.createdAt })));
}));
