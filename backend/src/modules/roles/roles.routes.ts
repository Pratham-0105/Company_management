import { Router } from "express";
import { z } from "zod";
import { auditFor } from "../../lib/audit.js";
import { badRequest, conflict, forbidden, notFound, ok, asyncHandler } from "../../lib/errors.js";
import { ALL_PERMISSION_CODES, isSuperAdmin, PERMISSIONS } from "../../lib/permissions.js";
import { authenticate, requirePermission } from "../../middleware/auth.js";
import { assertId } from "../../middleware/sanitize.js";
import { Role, PermissionDoc } from "../../models/Role.js";
import { User } from "../../models/User.js";

const serializeRole = (r: any) => ({
  id: String(r._id), name: r.name, code: r.code, description: r.description ?? "",
  permissions: r.permissions ?? [], privilegeLevel: r.privilegeLevel, isSystem: !!r.isSystem,
  userCount: r.userCount ?? 0, createdAt: r.createdAt, updatedAt: r.updatedAt,
});

export const rolesRouter = Router();
rolesRouter.use(authenticate);

rolesRouter.get("/", requirePermission("roles.view", "users.manage_roles"), asyncHandler(async (_req, res) => {
  const roles = await Role.find().sort({ privilegeLevel: -1 }).lean();
  const counts = await User.aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }]);
  const cmap = new Map(counts.map((c: any) => [String(c._id), c.count]));
  ok(res, roles.map((r) => serializeRole({ ...r, userCount: cmap.get(String(r._id)) ?? 0 })));
}));

rolesRouter.get("/permissions/catalog", asyncHandler(async (_req, res) => {
  // DB-backed catalog (seeded); fall back to code catalog.
  const docs = await PermissionDoc.find().lean();
  ok(res, docs.length ? docs.map((d) => ({ code: d.code, label: d.label, group: d.group })) : PERMISSIONS);
}));

const roleSchema = z.object({
  name: z.string().min(1).max(80), code: z.string().min(2).max(40).regex(/^[a-z0-9_]+$/),
  description: z.string().max(500).optional(), privilegeLevel: z.number().int().min(0).max(100).optional(),
  permissions: z.array(z.string()).optional(),
});
function assertPrivilege(req: any, level: number) {
  if (!isSuperAdmin(req.auth) && level >= req.auth.privilegeLevel) throw forbidden("Role privilege must be lower than your own");
}
function assertPermissionsValid(perms: string[]) {
  const bad = perms.filter((p) => !ALL_PERMISSION_CODES.includes(p));
  if (bad.length) throw badRequest(`Unknown permissions: ${bad.join(", ")}`);
}

rolesRouter.post("/", requirePermission("roles.manage"), asyncHandler(async (req, res) => {
  const data = roleSchema.parse(req.body);
  assertPrivilege(req, data.privilegeLevel ?? 20);
  assertPermissionsValid(data.permissions ?? []);
  if (await Role.findOne({ code: data.code }).lean()) throw conflict("Role code already exists");
  const role = await Role.create({ name: data.name, code: data.code, description: data.description ?? "", privilegeLevel: data.privilegeLevel ?? 20, permissions: data.permissions ?? [], isSystem: false });
  await auditFor(req, "role.created", "Role", role._id, { code: role.code });
  ok(res, { role: serializeRole(role) }, 201);
}));

rolesRouter.patch("/:id", requirePermission("roles.manage"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "role id");
  const role = await Role.findById(id).lean();
  if (!role) throw notFound("Role not found");
  const data = roleSchema.partial().parse(req.body);
  if (data.privilegeLevel !== undefined) assertPrivilege(req, data.privilegeLevel);
  if (data.permissions) assertPermissionsValid(data.permissions);
  if (data.code && data.code !== role.code) {
    if (role.isSystem) throw forbidden("System role codes cannot be changed");
    if (await Role.findOne({ code: data.code }).lean()) throw conflict("Role code already exists");
  }
  const update: Record<string, unknown> = { updatedAt: new Date() };
  if (data.name !== undefined) update.name = data.name;
  if (data.code !== undefined) update.code = data.code;
  if (data.description !== undefined) update.description = data.description;
  if (data.privilegeLevel !== undefined) update.privilegeLevel = data.privilegeLevel;
  if (data.permissions !== undefined) update.permissions = data.permissions;
  await Role.updateOne({ _id: id }, update);
  await auditFor(req, "role.updated", "Role", id, { fields: Object.keys(data) });
  ok(res, { role: serializeRole(await Role.findById(id).lean()) });
}));

rolesRouter.patch("/:id/permissions", requirePermission("roles.manage"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "role id");
  const { permissions } = z.object({ permissions: z.array(z.string()).max(100) }).parse(req.body);
  assertPermissionsValid(permissions);
  const role = await Role.findById(id).lean();
  if (!role) throw notFound("Role not found");
  if (role.code === "super_admin" && !isSuperAdmin(req.auth)) throw forbidden("Super Admin role cannot be modified by non-Super Admins");
  await Role.updateOne({ _id: id }, { permissions, updatedAt: new Date() });
  await auditFor(req, "role.permissions_updated", "Role", id, { permissions });
  ok(res, { role: serializeRole(await Role.findById(id).lean()) });
}));

rolesRouter.delete("/:id", requirePermission("roles.manage"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "role id");
  const role = await Role.findById(id).lean();
  if (!role) throw notFound("Role not found");
  if (role.isSystem) throw forbidden("System roles cannot be deleted");
  const inUse = await User.countDocuments({ role: id });
  if (inUse > 0) throw conflict(`Role is assigned to ${inUse} employee(s)`);
  await Role.deleteOne({ _id: id });
  await auditFor(req, "role.deleted", "Role", id, { code: role.code });
  ok(res, { deleted: true });
}));
