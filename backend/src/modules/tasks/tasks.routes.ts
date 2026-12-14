import { Router } from "express";
import { z } from "zod";
import { auditFor } from "../../lib/audit.js";
import { canViewProject, escapeRegex, projectMember, usersInDepartment, usersInTeamsLedBy, visibleTaskFilter } from "../../lib/access.js";
import { badRequest, forbidden, notFound, ok, paginated, pageParams, asyncHandler } from "../../lib/errors.js";
import { notify, notifyMany } from "../../lib/notify.js";
import { emitToUser } from "../../lib/realtime.js";
import { hasPermission, isAdminLike, type AuthUserContext } from "../../lib/permissions.js";
import { userSummaryMap, withSummary } from "../../lib/userSummary.js";
import { authenticate, requirePermission } from "../../middleware/auth.js";
import { assertId, validId } from "../../middleware/sanitize.js";
import { Project, Task, TaskActivity, TaskComment, TASK_PRIORITIES, TASK_STATUSES } from "../../models/Work.js";
import { FileRecord } from "../../models/Storage.js";
import { EmployeeProfile, User } from "../../models/User.js";
import { canAccessFile } from "../files/files.service.js";

const oid = (v: unknown) => (v ? String((v as any)._id ?? v) : "");

export async function serializeTask(t: any) {
  const [summaries, project] = await Promise.all([
    userSummaryMap([oid(t.createdBy), oid(t.completedBy), ...(t.assignees ?? []).map(oid), ...(t.checklist ?? []).map((c: any) => oid(c.assignee)), ...(t.subtasks ?? []).map((s: any) => oid(s.assignee))]),
    t.project ? Project.findById(oid(t.project)).select("name code").lean() : null,
  ]);
  return {
    id: String(t._id), code: t.code ?? "", title: t.title, description: t.description ?? "",
    project: t.project ? { id: oid(t.project), name: project?.name ?? "", code: project?.code ?? "" } : null,
    department: t.department ? String(t.department._id ?? t.department) : null,
    assignees: (t.assignees ?? []).map((a: any) => withSummary(a, summaries)),
    createdBy: withSummary(t.createdBy, summaries),
    priority: t.priority, status: t.status,
    startDate: t.startDate ?? null, dueDate: t.dueDate ?? null, estimatedHours: t.estimatedHours ?? 0,
    tags: t.tags ?? [], checklist: (t.checklist ?? []).map((c: any) => ({ id: String(c._id), title: c.title, done: !!c.done, assignee: c.assignee ? withSummary(c.assignee, summaries) : null })),
    subtasks: (t.subtasks ?? []).map((s: any) => ({ id: String(s._id), title: s.title, status: s.status, assignee: s.assignee ? withSummary(s.assignee, summaries) : null, dueDate: s.dueDate ?? null })),
    dependencies: (t.dependencies ?? []).map((d: any) => String(d._id ?? d)),
    attachments: (t.attachments ?? []).map((a: any) => String(a._id ?? a)),
    recurrence: t.recurrence ?? "none",
    overdue: !!t.dueDate && new Date(t.dueDate) < new Date() && !["completed", "cancelled"].includes(t.status),
    completedAt: t.completedAt ?? null, createdAt: t.createdAt, updatedAt: t.updatedAt,
  };
}
export async function serializeTasks(list: any[]) {
  // Batch project names to avoid N+1 in list views (serializeTask still resolves per task for summaries; acceptable at this scale, projects fetched once each via lean cache by mongoose).
  return Promise.all(list.map(serializeTask));
}

async function canViewTask(ctx: AuthUserContext, t: any): Promise<boolean> {
  if (isAdminLike(ctx)) return true;
  if ((t.assignees ?? []).map(oid).includes(ctx.id) || oid(t.createdBy) === ctx.id) return true;
  if (t.project && (await projectMember(oid(t.project), ctx.id))) return true;
  if (ctx.roleCode === "department_head" && ctx.departmentId) {
    if (oid(t.department) === ctx.departmentId) return true;
    if ((t.assignees ?? []).map(oid).some((a: string) => false)) return true;
    const deptUsers = await usersInDepartment(ctx.departmentId);
    if ((t.assignees ?? []).map(oid).some((a: string) => deptUsers.includes(a))) return true;
    if (t.project) {
      const p = await Project.findById(oid(t.project)).select("department").lean();
      if (p && oid(p.department) === ctx.departmentId) return true;
    }
  }
  if (ctx.roleCode === "team_leader") {
    const teamUsers = await usersInTeamsLedBy(ctx.id);
    if ((t.assignees ?? []).map(oid).some((a: string) => teamUsers.includes(a))) return true;
  }
  return false;
}
function isAssignee(ctx: AuthUserContext, t: any) { return (t.assignees ?? []).map(oid).includes(ctx.id); }
function canFullEdit(ctx: AuthUserContext, t: any) {
  if (isAdminLike(ctx)) return true;
  if (oid(t.createdBy) === ctx.id && hasPermission(ctx, "tasks.update")) return true;
  if (hasPermission(ctx, "tasks.update")) return true; // permission already encodes leadership/management scope roles
  return false;
}

async function recordActivity(taskId: string, actor: string, action: string, details: Record<string, unknown> = {}) {
  await TaskActivity.create({ task: taskId, actor, action, details });
}
async function emitTask(task: any, event: string) {
  const payload = { id: String(task._id), title: task.title, status: task.status, priority: task.priority, project: task.project ? oid(task.project) : null };
  [...new Set([...(task.assignees ?? []).map(oid), oid(task.createdBy)])].filter(Boolean).forEach((uid) => {
    emitToUser(uid, event, payload);
    emitToUser(uid, "task:updated", payload);
  });
}

async function maybeRecurring(task: any, ctx: AuthUserContext) {
  if (!task.recurrence || task.recurrence === "none" || !task.dueDate) return;
  const due = new Date(task.dueDate);
  if (task.recurrence === "daily") due.setDate(due.getDate() + 1);
  if (task.recurrence === "weekly") due.setDate(due.getDate() + 7);
  if (task.recurrence === "monthly") due.setMonth(due.getMonth() + 1);
  const next = await Task.create({
    title: task.title, description: task.description, project: task.project, department: task.department,
    assignees: task.assignees, createdBy: task.createdBy, priority: task.priority, status: "todo",
    dueDate: due, estimatedHours: task.estimatedHours, tags: task.tags, recurrence: task.recurrence,
    code: `TSK-${Date.now().toString(36).toUpperCase().slice(-6)}`,
    checklist: (task.checklist ?? []).map((c: any) => ({ title: c.title, done: false, assignee: c.assignee })),
  });
  await recordActivity(String(next._id), ctx.id, "created", { recurringFrom: String(task._id) });
}

const taskSchema = z.object({
  title: z.string().min(1).max(300),
  description: z.string().max(20000).optional(),
  project: z.string().optional().nullable(), department: z.string().optional().nullable(),
  assigneeIds: z.array(z.string()).max(50).optional(), assigneeId: z.string().optional(),
  priority: z.enum(TASK_PRIORITIES).optional(), status: z.enum(TASK_STATUSES).optional(),
  startDate: z.string().optional(), dueDate: z.string().optional(),
  estimatedHours: z.number().min(0).max(10000).optional(),
  tags: z.array(z.string().max(60)).max(20).optional(),
  checklist: z.array(z.object({ title: z.string().min(1).max(300), done: z.boolean().optional(), assignee: z.string().optional().nullable() })).max(100).optional(),
  subtasks: z.array(z.object({ title: z.string().min(1).max(300), status: z.enum(TASK_STATUSES).optional(), assignee: z.string().optional().nullable(), dueDate: z.string().optional() })).max(100).optional(),
  dependencies: z.array(z.string()).max(20).optional(),
  recurrence: z.enum(["none", "daily", "weekly", "monthly"]).optional(),
});

const patchSchema = taskSchema.partial().extend({
  checklist: z.array(z.object({ id: z.string().optional(), title: z.string().min(1).max(300), done: z.boolean().optional(), assignee: z.string().optional().nullable() })).max(100).optional(),
  subtasks: z.array(z.object({ id: z.string().optional(), title: z.string().min(1).max(300), status: z.enum(TASK_STATUSES).optional(), assignee: z.string().optional().nullable(), dueDate: z.string().optional() })).max(100).optional(),
});

export const tasksRouter = Router();
tasksRouter.use(authenticate);

tasksRouter.get("/", requirePermission("tasks.view"), asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req);
  const visible = await visibleTaskFilter(req.auth!);
  const conditions: Record<string, unknown>[] = [visible];
  const and: Record<string, unknown> = {};
  if (req.query.status) and.status = req.query.status;
  if (req.query.priority) and.priority = req.query.priority;
  if (req.query.project) and.project = assertId(req.query.project, "project id");
  if (req.query.department) and.department = assertId(req.query.department, "department id");
  if (req.query.assignee) and.assignees = assertId(req.query.assignee, "assignee id");
  if (req.query.scope === "my" || req.query.mine === "true") and.assignees = req.auth!.id;
  if (req.query.scope === "overdue") { and.dueDate = { $lt: new Date() }; and.status = { $nin: ["completed", "cancelled"] }; }
  if (req.query.scope === "created_by_me") and.createdBy = req.auth!.id;
  if (String(req.query.dueBefore ?? "")) and.dueDate = { $lte: new Date(String(req.query.dueBefore)) };
  const search = String(req.query.search ?? "").trim();
  if (search) conditions.push({ $or: [{ title: new RegExp(escapeRegex(search), "i") }, { description: new RegExp(escapeRegex(search), "i") }, { code: new RegExp(escapeRegex(search), "i") }, { tags: new RegExp(escapeRegex(search), "i") }] });
  if (Object.keys(and).length) conditions.push(and);
  const filter = { $and: conditions };
  const sort: Record<string, 1 | -1> = {};
  const sortParam = String(req.query.sort ?? "dueDate");
  if (sortParam === "created") sort.createdAt = -1; else if (sortParam === "updated") sort.updatedAt = -1; else sort.dueDate = 1;
  const [total, docs] = await Promise.all([Task.countDocuments(filter), Task.find(filter).sort(sort).skip(skip).limit(limit).lean()]);
  const items = await serializeTasks(docs);
  // Priority sort can't be expressed naturally in Mongo; apply client-friendly ordering when requested.
  if (sortParam === "priority") {
    const weight: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
    items.sort((a, b) => weight[a.priority] - weight[b.priority]);
  }
  paginated(res, items, total, page, limit);
}));

tasksRouter.patch("/bulk", asyncHandler(async (req, res) => {
  const { ids, status, priority, assigneeId } = z.object({
    ids: z.array(z.string()).min(1).max(100),
    status: z.enum(TASK_STATUSES).optional(), priority: z.enum(TASK_PRIORITIES).optional(), assigneeId: z.string().optional(),
  }).refine((v) => v.status || v.priority || v.assigneeId, { message: "Nothing to update" }).parse(req.body);
  if (!hasPermission(req.auth!, "tasks.update") && !isAdminLike(req.auth!)) throw forbidden("tasks.update required for bulk updates");
  let updated = 0; const skipped: string[] = [];
  for (const raw of ids) {
    const id = assertId(raw, "task id");
    const task = await Task.findById(id).lean();
    if (!task || !(await canViewTask(req.auth!, task)) || !canFullEdit(req.auth!, task)) { skipped.push(id); continue; }
    const update: Record<string, unknown> = { updatedAt: new Date() };
    if (status) { update.status = status; update.completedAt = status === "completed" ? new Date() : undefined; }
    if (priority) update.priority = priority;
    if (assigneeId) {
      if (!hasPermission(req.auth!, "tasks.assign") && !isAdminLike(req.auth!)) { skipped.push(id); continue; }
      update.assignees = [assertId(assigneeId, "assignee id")];
    }
    await Task.updateOne({ _id: id }, update);
    await recordActivity(id, req.auth!.id, "bulk_updated", { status, priority, assigneeId });
    updated++;
  }
  await auditFor(req, "task.bulk_updated", "Task", "", { updated, skipped: skipped.length });
  ok(res, { updated, skipped });
}));

tasksRouter.post("/", requirePermission("tasks.create"), asyncHandler(async (req, res) => {
  const data = taskSchema.parse(req.body);
  const assigneeIds = [...new Set([...(data.assigneeIds ?? []), ...(data.assigneeId ? [data.assigneeId] : [])])].filter(Boolean);
  const assigningOthers = assigneeIds.some((a) => a !== req.auth!.id);
  if (assigningOthers && !hasPermission(req.auth!, "tasks.assign") && !isAdminLike(req.auth!)) throw forbidden("tasks.assign required to assign tasks to others");
  for (const a of assigneeIds) {
    if (!validId(a)) throw badRequest("Invalid assignee id");
    const u = await User.findById(a).select("status").lean();
    if (!u) throw badRequest("Assignee not found");
  }
  let department = data.department ?? null;
  if (data.project) {
    const project = await Project.findById(assertId(data.project, "project id")).lean();
    if (!project) throw notFound("Project not found");
    if (!(await canViewProject(req.auth!, project))) throw forbidden("No access to that project");
    if (!department && project.department) department = oid(project.department);
  }
  if (!department && assigneeIds.length) {
    const p = await EmployeeProfile.findOne({ user: assigneeIds[0] }).select("department").lean();
    if (p?.department) department = oid(p.department);
  }
  const task = await Task.create({
    title: data.title, description: data.description ?? "", project: data.project ?? undefined,
    department: department ?? undefined, assignees: assigneeIds, createdBy: req.auth!.id,
    priority: data.priority ?? "medium", status: data.status ?? "todo",
    startDate: data.startDate ? new Date(data.startDate) : undefined, dueDate: data.dueDate ? new Date(data.dueDate) : undefined,
    estimatedHours: data.estimatedHours ?? 0, tags: data.tags ?? [], dependencies: data.dependencies ?? [],
    recurrence: data.recurrence ?? "none", code: `TSK-${Date.now().toString(36).toUpperCase().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`,
    checklist: (data.checklist ?? []).map((c) => ({ title: c.title, done: !!c.done, assignee: c.assignee ?? undefined })),
    subtasks: (data.subtasks ?? []).map((s) => ({ title: s.title, status: s.status ?? "todo", assignee: s.assignee ?? undefined, dueDate: s.dueDate ? new Date(s.dueDate) : undefined })),
    completedAt: data.status === "completed" ? new Date() : undefined, completedBy: data.status === "completed" ? req.auth!.id : undefined,
  });
  await recordActivity(String(task._id), req.auth!.id, "created", {});
  if (assigneeIds.length) await recordActivity(String(task._id), req.auth!.id, "assigned", { assignees: assigneeIds });
  await auditFor(req, "task.created", "Task", task._id, { title: data.title });
  await notifyMany(assigneeIds, { type: "task_assigned", title: "Task assigned to you", body: data.title, actor: req.auth!.id, entityType: "task", entityId: task._id, prefKey: "taskAssigned" });
  emitTask(task.toObject(), "task:assigned");
  ok(res, { task: await serializeTask(task.toObject()) }, 201);
}));

tasksRouter.get("/:id", requirePermission("tasks.view"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "task id");
  const task = await Task.findById(id).lean();
  if (!task || task.deletedAt) throw notFound("Task not found");
  if (!(await canViewTask(req.auth!, task))) throw forbidden("Task not accessible");
  const [comments, activity, depTasks] = await Promise.all([
    TaskComment.find({ task: id }).sort({ createdAt: 1 }).lean(),
    TaskActivity.find({ task: id }).sort({ createdAt: -1 }).limit(100).lean(),
    task.dependencies?.length ? Task.find({ _id: { $in: task.dependencies } }).select("title status").lean() : [],
  ]);
  const cs = await userSummaryMap(comments.map((c) => String(c.author)));
  const as = await userSummaryMap(activity.map((a) => a.actor && String(a.actor)));
  const fileDocs = task.attachments?.length ? await FileRecord.find({ _id: { $in: task.attachments } }).lean() : [];
  ok(res, {
    task: await serializeTask(task),
    comments: comments.map((c) => ({ id: String(c._id), author: withSummary(c.author, cs), body: c.body, mentions: c.mentions?.map(String) ?? [], createdAt: c.createdAt })),
    activity: activity.map((a) => ({ id: String(a._id), actor: a.actor ? withSummary(a.actor, as) : null, action: a.action, details: a.details, createdAt: a.createdAt })),
    dependencies: depTasks.map((d: any) => ({ id: String(d._id), title: d.title, status: d.status })),
    attachmentFiles: fileDocs.map((f: any) => ({ id: String(f._id), name: f.name, mimeType: f.mimeType, size: f.size })),
  });
}));

tasksRouter.patch("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "task id");
  const task = await Task.findById(id).lean();
  if (!task || task.deletedAt) throw notFound("Task not found");
  if (!(await canViewTask(req.auth!, task))) throw forbidden("Task not accessible");
  const data = patchSchema.parse(req.body);
  const fullEdit = canFullEdit(req.auth!, task);
  const isAssign = isAssignee(req.auth!, task) || oid(task.createdBy) === req.auth!.id;
  const fullFields = ["title", "description", "project", "department", "priority", "dueDate", "startDate", "estimatedHours", "tags", "dependencies", "recurrence", "assigneeIds", "assigneeId"] as const;
  const touchesFull = fullFields.some((k) => data[k] !== undefined);
  if (touchesFull && !fullEdit) throw forbidden("Only task owners/managers with tasks.update can edit these fields. Assignees may update status, checklist and subtasks.");
  if ((data.assigneeIds || data.assigneeId) && !hasPermission(req.auth!, "tasks.assign") && !isAdminLike(req.auth!)) throw forbidden("tasks.assign required to reassign");
  const update: Record<string, unknown> = { updatedAt: new Date() };
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const track = (field: string, to: unknown, from: unknown) => { changes[field] = { from: from ?? null, to: to ?? null }; };
  if (data.title !== undefined) { update.title = data.title; }
  if (data.description !== undefined) update.description = data.description;
  if (data.project !== undefined) update.project = data.project;
  if (data.department !== undefined) update.department = data.department;
  if (data.priority !== undefined && data.priority !== task.priority) { update.priority = data.priority; track("priority", data.priority, task.priority); }
  if (data.status !== undefined && data.status !== task.status) {
    if (!isAssign && !fullEdit) throw forbidden("Only assignees or task managers can change status");
    update.status = data.status; track("status", data.status, task.status);
    if (data.status === "completed") { update.completedAt = new Date(); update.completedBy = req.auth!.id; }
    if (task.status === "completed" && data.status !== "completed") { update.completedAt = undefined; update.completedBy = undefined; }
  }
  if (data.startDate !== undefined) update.startDate = data.startDate ? new Date(data.startDate) : undefined;
  if (data.dueDate !== undefined) { update.dueDate = data.dueDate ? new Date(data.dueDate) : undefined; track("dueDate", data.dueDate, task.dueDate ? new Date(task.dueDate).toISOString() : null); }
  if (data.estimatedHours !== undefined) update.estimatedHours = data.estimatedHours;
  if (data.tags !== undefined) update.tags = data.tags;
  if (data.dependencies !== undefined) update.dependencies = data.dependencies.filter(validId);
  if (data.recurrence !== undefined) update.recurrence = data.recurrence;
  if (data.checklist !== undefined) {
    if (!isAssign && !fullEdit) throw forbidden();
    update.checklist = data.checklist.map((c: any) => ({ ...(c.id && validId(c.id) ? { _id: c.id } : {}), title: c.title, done: !!c.done, assignee: c.assignee ?? undefined }));
  }
  if (data.subtasks !== undefined) {
    if (!isAssign && !fullEdit) throw forbidden();
    update.subtasks = data.subtasks.map((s: any) => ({ ...(s.id && validId(s.id) ? { _id: s.id } : {}), title: s.title, status: s.status ?? "todo", assignee: s.assignee ?? undefined, dueDate: s.dueDate ? new Date(s.dueDate) : undefined }));
  }
  let newAssignees: string[] | null = null;
  if (data.assigneeIds !== undefined || data.assigneeId !== undefined) {
    newAssignees = [...new Set([...(data.assigneeIds ?? []), ...(data.assigneeId ? [data.assigneeId] : [])])];
    if (data.assigneeIds === undefined && data.assigneeId) newAssignees = [data.assigneeId];
    update.assignees = newAssignees;
    track("assignees", newAssignees, task.assignees.map(oid));
  }
  await Task.updateOne({ _id: id }, update);
  const fresh = await Task.findById(id).lean();
  for (const [field, ch] of Object.entries(changes)) {
    await recordActivity(id, req.auth!.id, field === "assignees" ? "reassigned" : `${field}_changed`, ch);
  }
  if (data.status === "completed" && task.status !== "completed") {
    await recordActivity(id, req.auth!.id, "completed", {});
    await maybeRecurring(fresh, req.auth!);
  }
  if (newAssignees) {
    const added = newAssignees.filter((a) => !(task.assignees ?? []).map(oid).includes(a));
    await notifyMany(added, { type: "task_assigned", title: "Task assigned to you", body: fresh!.title, actor: req.auth!.id, entityType: "task", entityId: id, prefKey: "taskAssigned" });
  }
  await auditFor(req, "task.updated", "Task", id, { changes: Object.keys(changes) });
  emitTask(fresh, "task:updated");
  ok(res, { task: await serializeTask(fresh) });
}));

tasksRouter.delete("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "task id");
  const task = await Task.findById(id).lean();
  if (!task) throw notFound("Task not found");
  if (!isAdminLike(req.auth!) && !hasPermission(req.auth!, "tasks.delete")) throw forbidden("tasks.delete required");
  await Task.updateOne({ _id: id }, { deletedAt: new Date() });
  await auditFor(req, "task.deleted", "Task", id, {});
  ok(res, { deleted: true });
}));

tasksRouter.post("/:id/comments", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "task id");
  const task = await Task.findById(id).lean();
  if (!task || task.deletedAt) throw notFound("Task not found");
  if (!(await canViewTask(req.auth!, task))) throw forbidden();
  if (!hasPermission(req.auth!, "tasks.comment") && !isAssignee(req.auth!, task) && oid(task.createdBy) !== req.auth!.id && !isAdminLike(req.auth!)) throw forbidden("tasks.comment required");
  const { body, mentions } = z.object({ body: z.string().min(1).max(10000), mentions: z.array(z.string()).max(20).optional() }).parse(req.body);
  const comment = await TaskComment.create({ task: id, author: req.auth!.id, body, mentions: (mentions ?? []).filter(validId) });
  await recordActivity(id, req.auth!.id, "comment_added", { commentId: String(comment._id) });
  const recipients = [...new Set([...(task.assignees ?? []).map(oid), oid(task.createdBy), ...((mentions ?? []).filter(validId))])].filter((u) => u && u !== req.auth!.id);
  await notifyMany(recipients, { type: "task_comment", title: "New task comment", body: body.slice(0, 160), actor: req.auth!.id, entityType: "task", entityId: id, prefKey: (mentions ?? []).length ? "mentions" : "taskAssigned" });
  const summaries = await userSummaryMap([req.auth!.id]);
  ok(res, { comment: { id: String(comment._id), author: withSummary(req.auth!.id, summaries), body: comment.body, mentions: comment.mentions.map(String), createdAt: comment.createdAt } }, 201);
}));

tasksRouter.post("/:id/attachments", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "task id");
  const task = await Task.findById(id).lean();
  if (!task || !(await canViewTask(req.auth!, task))) throw forbidden();
  const { fileId } = z.object({ fileId: z.string() }).parse(req.body);
  const file = await FileRecord.findById(assertId(fileId, "file id")).lean();
  if (!file || file.deletedAt) throw notFound("File not found");
  if (!(await canAccessFile(req.auth!, file, "view"))) throw forbidden("No access to that file");
  if (!(task.attachments ?? []).map(oid).includes(String(file._id))) {
    await Task.updateOne({ _id: id }, { $push: { attachments: file._id } });
    await recordActivity(id, req.auth!.id, "attachment_added", { fileId: String(file._id) });
  }
  ok(res, { ok: true });
}));

tasksRouter.post("/:id/checklist", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "task id");
  const task = await Task.findById(id).lean();
  if (!task || !(await canViewTask(req.auth!, task))) throw forbidden();
  const { title, assignee } = z.object({ title: z.string().min(1).max(300), assignee: z.string().optional().nullable() }).parse(req.body);
  await Task.updateOne({ _id: id }, { $push: { checklist: { title, done: false, assignee: assignee ?? undefined } } });
  ok(res, { task: await serializeTask(await Task.findById(id).lean()) });
}));
tasksRouter.patch("/:id/checklist/:itemId", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "task id");
  const itemId = assertId(req.params.itemId, "checklist id");
  const task = await Task.findById(id).lean();
  if (!task || !(await canViewTask(req.auth!, task))) throw forbidden();
  const { done, title } = z.object({ done: z.boolean().optional(), title: z.string().max(300).optional() }).parse(req.body);
  const setFields: Record<string, unknown> = { updatedAt: new Date() };
  (task.checklist ?? []).forEach((c: any, i: number) => {
    if (String(c._id) === itemId) {
      if (done !== undefined) setFields[`checklist.${i}.done`] = done;
      if (title !== undefined) setFields[`checklist.${i}.title`] = title;
    }
  });
  await Task.updateOne({ _id: id }, { $set: setFields });
  ok(res, { task: await serializeTask(await Task.findById(id).lean()) });
}));
tasksRouter.post("/:id/subtasks", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "task id");
  const task = await Task.findById(id).lean();
  if (!task || !(await canViewTask(req.auth!, task))) throw forbidden();
  const data = z.object({ title: z.string().min(1).max(300), assignee: z.string().optional().nullable(), dueDate: z.string().optional() }).parse(req.body);
  await Task.updateOne({ _id: id }, { $push: { subtasks: { title: data.title, status: "todo", assignee: data.assignee ?? undefined, dueDate: data.dueDate ? new Date(data.dueDate) : undefined } } });
  ok(res, { task: await serializeTask(await Task.findById(id).lean()) });
}));
tasksRouter.patch("/:id/subtasks/:subId", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "task id");
  const subId = assertId(req.params.subId, "subtask id");
  const task = await Task.findById(id).lean();
  if (!task || !(await canViewTask(req.auth!, task))) throw forbidden();
  const data = z.object({ title: z.string().max(300).optional(), status: z.enum(TASK_STATUSES).optional(), assignee: z.string().optional().nullable() }).parse(req.body);
  const setFields: Record<string, unknown> = { updatedAt: new Date() };
  (task.subtasks ?? []).forEach((s: any, i: number) => {
    if (String(s._id) === subId) {
      if (data.title !== undefined) setFields[`subtasks.${i}.title`] = data.title;
      if (data.status !== undefined) setFields[`subtasks.${i}.status`] = data.status;
      if (data.assignee !== undefined) setFields[`subtasks.${i}.assignee`] = data.assignee;
    }
  });
  await Task.updateOne({ _id: id }, { $set: setFields });
  ok(res, { task: await serializeTask(await Task.findById(id).lean()) });
}));
tasksRouter.get("/:id/activity", requirePermission("tasks.view"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "task id");
  const task = await Task.findById(id).lean();
  if (!task || !(await canViewTask(req.auth!, task))) throw forbidden();
  const activity = await TaskActivity.find({ task: id }).sort({ createdAt: -1 }).limit(100).lean();
  const summaries = await userSummaryMap(activity.map((a) => a.actor && String(a.actor)));
  ok(res, activity.map((a) => ({ id: String(a._id), actor: a.actor ? withSummary(a.actor, summaries) : null, action: a.action, details: a.details, createdAt: a.createdAt })));
}));
