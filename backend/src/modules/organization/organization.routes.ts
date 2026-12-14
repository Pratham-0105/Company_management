import { Router } from "express";
import { z } from "zod";
import { auditFor } from "../../lib/audit.js";
import { badRequest, conflict, forbidden, notFound, ok, asyncHandler } from "../../lib/errors.js";
import { userSummaryMap } from "../../lib/userSummary.js";
import { authenticate, requirePermission } from "../../middleware/auth.js";
import { assertId } from "../../middleware/sanitize.js";
import { Department, Designation, Team } from "../../models/Organization.js";
import { EmployeeProfile } from "../../models/User.js";
import { Project } from "../../models/Work.js";

export const organizationRouter = Router();
organizationRouter.use(authenticate);

const deptSchema = z.object({
  name: z.string().min(1).max(120), code: z.string().min(1).max(40).regex(/^[a-z0-9_-]+$/i),
  description: z.string().max(1000).optional(), head: z.string().optional().nullable(), parent: z.string().optional().nullable(),
});
const serDept = (d: any, head?: any, count = 0) => ({
  id: String(d._id), name: d.name, code: d.code, description: d.description ?? "",
  head: d.head ? (head ?? { id: String(d.head) }) : null, parent: d.parent ? String(d.parent._id ?? d.parent) : null,
  employeeCount: count, createdAt: d.createdAt,
});

organizationRouter.get("/departments", asyncHandler(async (_req, res) => {
  const depts = await Department.find({ archivedAt: null }).sort({ name: 1 }).lean();
  const heads = await userSummaryMap(depts.map((d) => d.head && String(d.head)));
  const counts = await EmployeeProfile.aggregate([{ $group: { _id: "$department", count: { $sum: 1 } } }]);
  const cmap = new Map(counts.map((c: any) => [String(c._id), c.count]));
  ok(res, depts.map((d) => serDept(d, d.head ? heads.get(String(d.head)) : undefined, cmap.get(String(d._id)) ?? 0)));
}));
organizationRouter.get("/departments/:id", asyncHandler(async (req, res) => {
  const d = await Department.findOne({ _id: assertId(req.params.id, "department id"), archivedAt: null }).lean();
  if (!d) throw notFound("Department not found");
  const heads = await userSummaryMap([d.head && String(d.head)]);
  const count = await EmployeeProfile.countDocuments({ department: d._id });
  ok(res, { department: serDept(d, d.head ? heads.get(String(d.head)) : undefined, count) });
}));
organizationRouter.post("/departments", requirePermission("departments.manage"), asyncHandler(async (req, res) => {
  const data = deptSchema.parse(req.body);
  if (await Department.findOne({ code: data.code.toLowerCase() }).lean()) throw conflict("Department code exists");
  const dept = await Department.create({ name: data.name, code: data.code.toLowerCase(), description: data.description ?? "", head: data.head ?? undefined, parent: data.parent ?? undefined });
  await auditFor(req, "department.created", "Department", dept._id, { code: dept.code });
  ok(res, { department: serDept(dept.toObject()) }, 201);
}));
organizationRouter.patch("/departments/:id", requirePermission("departments.manage"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "department id");
  const dept = await Department.findOne({ _id: id, archivedAt: null }).lean();
  if (!dept) throw notFound("Department not found");
  const data = deptSchema.partial().parse(req.body);
  if (data.code && data.code.toLowerCase() !== dept.code && (await Department.findOne({ code: data.code.toLowerCase() }).lean())) throw conflict("Department code exists");
  const update: Record<string, unknown> = { updatedAt: new Date() };
  if (data.name !== undefined) update.name = data.name;
  if (data.code !== undefined) update.code = data.code.toLowerCase();
  if (data.description !== undefined) update.description = data.description;
  if (data.head !== undefined) update.head = data.head;
  if (data.parent !== undefined) update.parent = data.parent;
  await Department.updateOne({ _id: id }, update);
  await auditFor(req, "department.updated", "Department", id, {});
  ok(res, { department: serDept(await Department.findById(id).lean()) });
}));
organizationRouter.delete("/departments/:id", requirePermission("departments.manage"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "department id");
  const employees = await EmployeeProfile.countDocuments({ department: id });
  const projects = await Project.countDocuments({ department: id, archivedAt: null });
  if (employees || projects) throw badRequest(`Cannot archive: ${employees} employee(s) and ${projects} project(s) still reference it. Reassign them first.`);
  await Department.updateOne({ _id: id }, { archivedAt: new Date() });
  await auditFor(req, "department.archived", "Department", id, {});
  ok(res, { archived: true });
}));

// Teams
const teamSchema = z.object({ name: z.string().min(1).max(120), department: z.string().optional().nullable(), lead: z.string().optional().nullable(), description: z.string().max(1000).optional() });
const serTeam = (t: any) => ({ id: String(t._id), name: t.name, description: t.description ?? "", department: t.department ? String(t.department._id ?? t.department) : null, lead: t.lead ? String(t.lead._id ?? t.lead) : null, createdAt: t.createdAt });
organizationRouter.get("/teams", asyncHandler(async (_req, res) => {
  const teams = await Team.find({ archivedAt: null }).sort({ name: 1 }).lean();
  ok(res, teams.map(serTeam));
}));
organizationRouter.post("/teams", requirePermission("teams.manage", "departments.manage"), asyncHandler(async (req, res) => {
  const data = teamSchema.parse(req.body);
  const team = await Team.create({ name: data.name, department: data.department ?? undefined, lead: data.lead ?? undefined, description: data.description ?? "" });
  await auditFor(req, "team.created", "Team", team._id, {});
  ok(res, { team: serTeam(team.toObject()) }, 201);
}));
organizationRouter.patch("/teams/:id", requirePermission("teams.manage", "departments.manage"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "team id");
  const team = await Team.findOne({ _id: id, archivedAt: null }).lean();
  if (!team) throw notFound("Team not found");
  const data = teamSchema.partial().parse(req.body);
  await Team.updateOne({ _id: id }, data);
  ok(res, { team: serTeam(await Team.findById(id).lean()) });
}));
organizationRouter.delete("/teams/:id", requirePermission("teams.manage", "departments.manage"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "team id");
  await Team.updateOne({ _id: id }, { archivedAt: new Date() });
  await auditFor(req, "team.archived", "Team", id, {});
  ok(res, { archived: true });
}));

// Designations (separate from roles!)
const desSchema = z.object({ name: z.string().min(1).max(120), department: z.string().optional().nullable(), level: z.number().int().min(0).max(100).optional() });
organizationRouter.get("/designations", asyncHandler(async (_req, res) => {
  const items = await Designation.find().sort({ level: -1, name: 1 }).lean();
  ok(res, items.map((d: any) => ({ id: String(d._id), name: d.name, department: d.department ? String(d.department) : null, level: d.level })));
}));
organizationRouter.post("/designations", requirePermission("designations.manage", "departments.manage"), asyncHandler(async (req, res) => {
  const data = desSchema.parse(req.body);
  if (await Designation.findOne({ name: data.name }).lean()) throw conflict("Designation exists");
  const d = await Designation.create({ name: data.name, department: data.department ?? undefined, level: data.level ?? 0 });
  await auditFor(req, "designation.created", "Designation", d._id, {});
  ok(res, { designation: { id: String(d._id), name: d.name, level: d.level } }, 201);
}));
organizationRouter.patch("/designations/:id", requirePermission("designations.manage", "departments.manage"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "designation id");
  const data = desSchema.partial().parse(req.body);
  const d = await Designation.findByIdAndUpdate(id, data, { new: true }).lean();
  if (!d) throw notFound("Designation not found");
  ok(res, { designation: { id: String(d._id), name: d.name, department: d.department ? String(d.department) : null, level: d.level } });
}));
organizationRouter.delete("/designations/:id", requirePermission("designations.manage", "departments.manage"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "designation id");
  const inUse = await EmployeeProfile.countDocuments({ designationRef: id });
  if (inUse) throw badRequest(`Designation is used by ${inUse} employee(s)`);
  await Designation.deleteOne({ _id: id });
  ok(res, { deleted: true });
}));
