import { FilePermission, FileRecord, FileVersion, Folder } from "../../models/Storage.js";
import { AuditLog } from "../../models/System.js";
import { env } from "../../config/env.js";
import { getStorage } from "../../services/storage/index.js";
import { isAdminLike, isSuperAdmin, type AuthUserContext } from "../../lib/permissions.js";
import { isDepartmentHead, isProjectMember } from "../../lib/access.js";

const RANK: Record<string, number> = { view: 1, download: 2, edit: 3, delete: 4 };
const oid = (v: unknown) => (v ? String((v as any)._id ?? v) : "");

export async function folderAncestors(folderId: string | null | undefined): Promise<string[]> {
  const ids: string[] = [];
  let cur: string | null = folderId ?? null;
  const seen = new Set<string>();
  while (cur && !seen.has(cur) && ids.length < 25) {
    seen.add(cur);
    ids.push(cur);
    const f = await Folder.findById(cur).select("parent").lean();
    cur = f?.parent ? String(f.parent) : null;
  }
  return ids;
}

async function hasGrant(ctx: AuthUserContext, file: any, folderIds: string[], need: string): Promise<boolean> {
  const targets = [{ t: "file", id: String(file._id) }, ...folderIds.map((id) => ({ t: "folder", id }))];
  const grants = await FilePermission.find({
    $or: targets.map((x) => ({ targetType: x.t, target: x.id })),
    $and: [{ $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] }],
  }).lean();
  for (const g of grants) {
    if (RANK[g.access] < RANK[need]) continue;
    if (g.granteeType === "company") return true;
    if (g.granteeType === "user" && oid(g.grantee) === ctx.id) return true;
    if (g.granteeType === "department" && oid(g.grantee) === ctx.departmentId) return true;
    if (g.granteeType === "project" && oid(g.grantee) && (await isProjectMember(oid(g.grantee), ctx.id))) return true;
  }
  return false;
}

export async function canAccessFile(ctx: AuthUserContext, file: any, need: "view" | "download" | "edit" | "delete" = "view"): Promise<boolean> {
  if (isSuperAdmin(ctx)) return true;
  if (oid(file.uploadedBy) === ctx.id) return true;
  const folderIds = await folderAncestors(file.folder ? oid(file.folder) : null);
  if (await hasGrant(ctx, file, folderIds, need)) return true;
  // Inherited folder visibility for company/department folders.
  const vis = file.visibility;
  if (vis === "company" && ctx.roleCode !== "guest") return need === "view" || need === "download";
  if (vis === "department" && file.department) {
    if (oid(file.department) === ctx.departmentId || (await isDepartmentHead(oid(file.department), ctx.id)) || isAdminLike(ctx)) return need !== "delete";
  }
  if (vis === "project" && file.project) {
    if ((await isProjectMember(oid(file.project), ctx.id)) || isAdminLike(ctx)) return need !== "delete" || isAdminLike(ctx);
  }
  // Folder-level department/project visibility inherited when file visibility is private to uploader's folder.
  for (const fid of folderIds) {
    const folder = await Folder.findById(fid).lean();
    if (!folder) continue;
    if (folder.visibility === "company" && ctx.roleCode !== "guest" && file.visibility !== "private") return need === "view" || need === "download";
    if (folder.visibility === "department" && folder.department && oid(folder.department) === ctx.departmentId) return need !== "delete";
    if (folder.visibility === "project" && folder.project && (await isProjectMember(oid(folder.project), ctx.id))) return need !== "delete";
    if (folder.isSystem && folder.visibility === "company") return need === "view" || need === "download";
  }
  return false;
}

export async function canAccessFolder(ctx: AuthUserContext, folder: any, need: "view" | "edit" = "view"): Promise<boolean> {
  if (isSuperAdmin(ctx)) return true;
  if (oid(folder.createdBy) === ctx.id) return true;
  const ancestors = await folderAncestors(String(folder._id));
  const fake = { _id: folder._id, folder: folder.parent ?? null, visibility: folder.visibility, department: folder.department, project: folder.project, uploadedBy: folder.createdBy };
  if (await hasGrant(ctx, fake, ancestors.slice(1), need === "edit" ? "edit" : "view")) return true;
  if (folder.visibility === "company" && ctx.roleCode !== "guest") return true;
  if (folder.visibility === "department" && folder.department && oid(folder.department) === ctx.departmentId) return true;
  if (folder.visibility === "project" && folder.project && (await isProjectMember(oid(folder.project), ctx.id))) return true;
  if (isAdminLike(ctx) && folder.visibility !== "private") return true;
  return false;
}

/** Visible file filter (list/search/counts). Returns {} for admins who may see non-private files. */
export async function visibleFileIds(ctx: AuthUserContext, limit = 10000): Promise<string[] | null> {
  if (isSuperAdmin(ctx)) return null;
  const files = await FileRecord.find({ deletedAt: null }).select("_id uploadedBy folder visibility department project").limit(limit).lean();
  const out: string[] = [];
  for (const f of files) {
    if (await canAccessFile(ctx, f, "view")) out.push(String(f._id));
  }
  return out;
}

export async function ensureDefaultFolders(createdBy: string) {
  const make = async (name: string, parent: string | null, visibility: string, department?: string) => {
    const existing = await Folder.findOne({ name, parent: parent ?? null, isSystem: true }).lean();
    if (existing) return existing;
    return Folder.create({ name, parent: parent ?? undefined, createdBy, visibility, department: department ?? undefined, isSystem: true });
  };
  const root = await make("Company Workspace", null, "company");
  const docs = await make("Company Documents", String(root._id), "company");
  for (const n of ["Policies", "Legal", "Contracts", "Company Assets", "Branding"]) await make(n, String(docs._id), "company");
  const depts = await make("Departments", String(root._id), "company");
  for (const n of ["Engineering", "Marketing", "Sales", "Human Resources", "Finance"]) await make(n, String(depts._id), "department");
  await make("Projects", String(root._id), "company");
  for (const n of ["Shared Resources", "Templates", "Meeting Documents", "Archive"]) await make(n, String(root._id), "company");
  return root;
}

/**
 * Google Drive retention sweep: Drive-backed files older than the configured
 * retention window (GOOGLE_DRIVE_RETENTION_DAYS, default 60) have their bytes
 * deleted from Drive. Active files are soft-deleted in the app (record kept
 * for audit); already-trashed files just get purgedAt stamped. Runs daily
 * from the server (when STORAGE_PROVIDER=google-drive) and on demand via
 * POST /api/storage/retention/run (storage.manage).
 */
export async function runDriveRetentionSweep(days: number = env.googleDrive.retentionDays): Promise<{ deleted: number; purged: number; retentionDays: number }> {
  if (!days || days <= 0) return { deleted: 0, purged: 0, retentionDays: days };
  const cutoff = new Date(Date.now() - days * 86400_000);
  const storage = getStorage();
  const deleteObjectsFor = async (file: any) => {
    const versions = await FileVersion.find({ file: file._id }).select("storageKey").lean();
    const keys = [...new Set([file.storageKey, ...versions.map((v: any) => v.storageKey)].filter(Boolean))];
    for (const k of keys) await storage.delete(String(k)).catch((e) => console.error(`[retention] delete failed for ${file.name}:`, e instanceof Error ? e.message : e));
  };
  let deleted = 0;
  const active = await FileRecord.find({ storageProvider: "google-drive", deletedAt: null, createdAt: { $lt: cutoff } }).lean();
  for (const f of active) {
    await deleteObjectsFor(f);
    await FileRecord.updateOne({ _id: f._id }, { deletedAt: new Date(), purgedAt: new Date() });
    await AuditLog.create({ actor: undefined, actorEmail: "system", action: "file.auto_deleted_retention", entityType: "File", entityId: String(f._id), metadata: { name: f.name, retentionDays: days, ageDays: Math.floor((Date.now() - new Date(f.createdAt).getTime()) / 86400_000) } }).catch(() => undefined);
    deleted++;
  }
  let purged = 0;
  const trashed = await FileRecord.find({ storageProvider: "google-drive", deletedAt: { $ne: null }, purgedAt: null, createdAt: { $lt: cutoff } }).lean();
  for (const f of trashed) {
    await deleteObjectsFor(f);
    await FileRecord.updateOne({ _id: f._id }, { purgedAt: new Date() });
    purged++;
  }
  if (deleted || purged) console.log(`[retention] swept google-drive files: ${deleted} auto-deleted, ${purged} purged (>${days}d)`);
  return { deleted, purged, retentionDays: days };
}

export function serializeFile(f: any) {
  return {
    id: String(f._id), name: f.name, originalName: f.originalName, mimeType: f.mimeType, size: f.size,
    folder: f.folder ? (typeof f.folder === "object" && f.folder._id ? { id: String(f.folder._id), name: f.folder.name } : { id: String(f.folder) }) : null,
    uploadedBy: f.uploadedBy ? (typeof f.uploadedBy === "object" && (f.uploadedBy._id || f.uploadedBy.fullName) ? { id: String(f.uploadedBy._id ?? f.uploadedBy), fullName: f.uploadedBy.fullName ?? f.uploadedBy.email ?? "" } : { id: String(f.uploadedBy) }) : null,
    department: f.department ?? null, project: f.project ?? null, visibility: f.visibility,
    version: f.version, pdfPages: f.pdfPages ?? 0, deletedAt: f.deletedAt ?? null, purgedAt: f.purgedAt ?? null, createdAt: f.createdAt, updatedAt: f.updatedAt,
    storageProvider: f.storageProvider,
  };
}
