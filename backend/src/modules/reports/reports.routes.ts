import { Router } from "express";
import { visibleTaskFilter } from "../../lib/access.js";
import { asyncHandler, ok } from "../../lib/errors.js";
import { authenticate, requirePermission } from "../../middleware/auth.js";
import { assertId } from "../../middleware/sanitize.js";
import { Project, Task } from "../../models/Work.js";
import { FileRecord } from "../../models/Storage.js";
import { Department } from "../../models/Organization.js";
import { EmployeeProfile, User } from "../../models/User.js";
import { userSummaryMap } from "../../lib/userSummary.js";

export const reportsRouter = Router();
reportsRouter.use(authenticate);
reportsRouter.use(requirePermission("reports.view"));

reportsRouter.get("/tasks", asyncHandler(async (req, res) => {
  const visible = await visibleTaskFilter(req.auth!);
  const match: Record<string, unknown> = { deletedAt: null };
  if (Object.keys(visible).length) Object.assign(match, visible);
  const now = new Date();
  const [byStatus, byPriority, overdue, total, completed, createdTrend, completedTrend, byAssignee] = await Promise.all([
    Task.aggregate([{ $match: match }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
    Task.aggregate([{ $match: match }, { $group: { _id: "$priority", count: { $sum: 1 } } }]),
    Task.countDocuments({ ...match, dueDate: { $lt: now }, status: { $nin: ["completed", "cancelled"] } }),
    Task.countDocuments(match),
    Task.countDocuments({ ...match, status: "completed" }),
    Task.aggregate([{ $match: { ...match, createdAt: { $gte: new Date(now.getTime() - 14 * 86400_000) } } }, { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
    Task.aggregate([{ $match: { ...match, completedAt: { $gte: new Date(now.getTime() - 14 * 86400_000) } } }, { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$completedAt" } }, count: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
    Task.aggregate([{ $match: { ...match, status: { $nin: ["completed", "cancelled"] } } }, { $unwind: "$assignees" }, { $group: { _id: "$assignees", open: { $sum: 1 } } }, { $sort: { open: -1 } }, { $limit: 20 }]),
  ]);
  const summaries = await userSummaryMap(byAssignee.map((r: any) => String(r._id)));
  ok(res, {
    total, completed, overdue,
    byStatus: Object.fromEntries(byStatus.map((r: any) => [r._id, r.count])),
    byPriority: Object.fromEntries(byPriority.map((r: any) => [r._id, r.count])),
    trend: {
      created: createdTrend.map((r: any) => ({ date: r._id, count: r.count })),
      completed: completedTrend.map((r: any) => ({ date: r._id, count: r.count })),
    },
    openByEmployee: byAssignee.map((r: any) => ({ user: summaries.get(String(r._id)) ?? { id: String(r._id), fullName: "Unknown" }, open: r.open })),
  });
}));

reportsRouter.get("/projects", asyncHandler(async (req, res) => {
  const ctx = req.auth!;
  const visible = await visibleTaskFilter(ctx);
  void visible;
  const { accessibleProjectIds } = await import("../../lib/access.js");
  const ids = await accessibleProjectIds(ctx);
  const filter: Record<string, unknown> = { archivedAt: null };
  if (ids !== null) filter.$or = [{ _id: { $in: ids } }, { visibility: "company" }];
  const projects = await Project.find(filter).lean();
  const now = new Date();
  const byStatus: Record<string, number> = {};
  let delayed = 0;
  const rows: any[] = [];
  for (const p of projects) {
    byStatus[p.status] = (byStatus[p.status] ?? 0) + 1;
    const isDelayed = !!p.targetDate && new Date(p.targetDate) < now && !["completed", "archived"].includes(p.status);
    if (isDelayed) delayed++;
    const [total, done] = await Promise.all([
      Task.countDocuments({ project: p._id, deletedAt: null }),
      Task.countDocuments({ project: p._id, status: "completed", deletedAt: null }),
    ]);
    rows.push({ id: String(p._id), name: p.name, code: p.code ?? "", status: p.status, priority: p.priority, targetDate: p.targetDate ?? null, delayed: isDelayed, taskTotal: total, taskDone: done, progress: total ? Math.round((done / total) * 100) : 0 });
  }
  ok(res, { total: projects.length, byStatus, delayed, projects: rows });
}));

reportsRouter.get("/employees", asyncHandler(async (req, res) => {
  if (req.query.department) assertId(req.query.department, "department id");
  const users = await User.find(req.query.department ? {} : {}).select("status email").lean();
  const profiles = await EmployeeProfile.find(req.query.department ? { department: req.query.department } : {}).lean();
  const userMap = new Map(users.map((u) => [String(u._id), u]));
  const deptIds = [...new Set(profiles.map((p) => p.department && String(p.department)))].filter(Boolean) as string[];
  const depts = deptIds.length ? await Department.find({ _id: { $in: deptIds } }).select("name").lean() : [];
  const deptMap = new Map(depts.map((d: any) => [String(d._id), d.name]));
  const byDepartment: Record<string, number> = {};
  for (const p of profiles) {
    const name = p.department ? (deptMap.get(String(p.department)) ?? "Unknown") : "No department";
    byDepartment[name] = (byDepartment[name] ?? 0) + 1;
  }
  const workloadIds = profiles.map((p) => String(p.user));
  const open = workloadIds.length ? await Task.aggregate([
    { $match: { assignees: { $in: workloadIds }, status: { $nin: ["completed", "cancelled"] }, deletedAt: null } },
    { $unwind: "$assignees" }, { $group: { _id: "$assignees", open: { $sum: 1 } } },
  ]) : [];
  const done = workloadIds.length ? await Task.aggregate([
    { $match: { assignees: { $in: workloadIds }, status: "completed", deletedAt: null } },
    { $unwind: "$assignees" }, { $group: { _id: "$assignees", done: { $sum: 1 } } },
  ]) : [];
  const openMap = new Map(open.map((r: any) => [String(r._id), r.open]));
  const doneMap = new Map(done.map((r: any) => [String(r._id), r.done]));
  ok(res, {
    totalEmployees: profiles.length,
    byStatus: users.reduce((acc: Record<string, number>, u) => { acc[u.status] = (acc[u.status] ?? 0) + 1; return acc; }, {}),
    byDepartment,
    workload: profiles.map((p) => ({
      user: { id: String(p.user), fullName: p.fullName, email: userMap.get(String(p.user))?.email ?? "" },
      designation: p.designation ?? "",
      department: p.department ? deptMap.get(String(p.department)) ?? null : null,
      openTasks: openMap.get(String(p.user)) ?? 0,
      completedTasks: doneMap.get(String(p.user)) ?? 0,
    })).sort((a, b) => b.openTasks - a.openTasks),
  });
}));

reportsRouter.get("/storage", asyncHandler(async (req, res) => {
  const docs = await FileRecord.find({ deletedAt: null }).select("size mimeType department project createdAt").lean();
  const byType: Record<string, number> = {};
  let total = 0;
  for (const f of docs) { total += f.size; const t = f.mimeType || "other"; byType[t] = (byType[t] ?? 0) + f.size; }
  ok(res, { totalBytes: total, fileCount: docs.length, byMimeType: byType });
}));

reportsRouter.get("/summary", asyncHandler(async (_req, res) => {
  // Frontend reports page calls the specific endpoints; this is a convenience alias.
  ok(res, { message: "Use /reports/tasks, /reports/projects, /reports/employees, /reports/storage" });
}));
