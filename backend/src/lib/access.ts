import { Types } from "mongoose";
import { Project, ProjectMember } from "../models/Work.js";
import { Department } from "../models/Organization.js";
import { EmployeeProfile } from "../models/User.js";
import type { AuthUserContext } from "./permissions.js";
import { isAdminLike, isSuperAdmin } from "./permissions.js";

const oid = (v: unknown) => (v ? String((v as any)._id ?? v) : "");

export async function projectMember(projectId: string, userId: string) {
  return ProjectMember.findOne({ project: projectId, user: userId }).lean();
}
export async function isProjectMember(projectId: string, userId: string) {
  return !!(await projectMember(projectId, userId));
}
/** null = all projects visible */
export async function accessibleProjectIds(ctx: AuthUserContext): Promise<string[] | null> {
  if (isAdminLike(ctx)) return null;
  const memberOf = await ProjectMember.find({ user: ctx.id }).select("project").lean();
  const ids = new Set(memberOf.map((m) => String(m.project)));
  if (ctx.roleCode === "department_head" && ctx.departmentId) {
    const depts = await Project.find({ department: ctx.departmentId, archivedAt: null }).select("_id").lean();
    depts.forEach((p) => ids.add(String(p._id)));
  }
  return [...ids];
}
export async function canViewProject(ctx: AuthUserContext, project: any): Promise<boolean> {
  if (isAdminLike(ctx) || isSuperAdmin(ctx)) return true;
  if (project.visibility === "company") return ctx.roleCode !== "guest";
  if (!!project.department && ctx.roleCode === "department_head" && oid(project.department) === ctx.departmentId) return true;
  return isProjectMember(String(project._id), ctx.id);
}
export async function assertCanViewProject(ctx: AuthUserContext, project: any) {
  if (!(await canViewProject(ctx, project))) return false;
  return true;
}

export async function usersInDepartment(departmentId?: string | null): Promise<string[]> {
  if (!departmentId) return [];
  const profiles = await EmployeeProfile.find({ department: departmentId }).select("user").lean();
  return profiles.map((p) => String(p.user));
}
export async function usersInTeamsLedBy(userId: string): Promise<string[]> {
  const { Team } = await import("../models/Organization.js");
  const teams = await Team.find({ lead: userId, archivedAt: null }).select("_id").lean();
  if (!teams.length) return [];
  const profiles = await EmployeeProfile.find({ team: { $in: teams.map((t) => t._id) } }).select("user").lean();
  return profiles.map((p) => String(p.user));
}

/** Mongo filter for tasks visible to the user (null-ish {} = all). */
export async function visibleTaskFilter(ctx: AuthUserContext): Promise<Record<string, unknown>> {
  if (isAdminLike(ctx)) return {};
  const ors: Record<string, unknown>[] = [
    { assignees: ctx.id },
    { createdBy: ctx.id },
  ];
  const memberOf = await ProjectMember.find({ user: ctx.id }).select("project").lean();
  if (memberOf.length) ors.push({ project: { $in: memberOf.map((m) => m.project) } });
  if (ctx.roleCode === "department_head" && ctx.departmentId) {
    const deptUsers = await usersInDepartment(ctx.departmentId);
    const deptProjects = await Project.find({ department: ctx.departmentId }).select("_id").lean();
    ors.push({ department: ctx.departmentId });
    if (deptProjects.length) ors.push({ project: { $in: deptProjects.map((p) => p._id) } });
    if (deptUsers.length) ors.push({ assignees: { $in: deptUsers } });
  }
  if (ctx.roleCode === "team_leader") {
    const teamUsers = await usersInTeamsLedBy(ctx.id);
    if (teamUsers.length) ors.push({ assignees: { $in: teamUsers } });
  }
  return { $or: ors, deletedAt: null };
}

export async function isDepartmentHead(departmentId: string, userId: string): Promise<boolean> {
  if (!departmentId) return false;
  const dept = await Department.findById(departmentId).select("head").lean();
  return !!dept?.head && String(dept.head) === userId;
}

export async function visibleKnowledgeFilter(ctx: AuthUserContext): Promise<Record<string, unknown>> {
  if (isAdminLike(ctx)) return { archivedAt: null };
  const ors: Record<string, unknown>[] = [{ visibility: "company" }, { createdBy: ctx.id }];
  if (ctx.departmentId) ors.push({ visibility: "department", department: ctx.departmentId });
  return { archivedAt: null, $or: ors };
}

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const idOrNull = (v: unknown) => (v && Types.ObjectId.isValid(String(v)) ? String(v) : null);
