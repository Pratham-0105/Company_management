import { Router } from "express";
import { randomUUID } from "node:crypto";
import multer from "multer";
import { z } from "zod";
import { env } from "../../config/env.js";
import { auditFor } from "../../lib/audit.js";
import { canViewProject, escapeRegex, isDepartmentHead, isProjectMember } from "../../lib/access.js";
import { badRequest, forbidden, notFound, ok, ApiError, asyncHandler } from "../../lib/errors.js";
import { notify } from "../../lib/notify.js";
import { hasPermission, isAdminLike, isSuperAdmin, type AuthUserContext } from "../../lib/permissions.js";
import { userSummaryMap, withSummary } from "../../lib/userSummary.js";
import { authenticate, requirePermission } from "../../middleware/auth.js";
import { assertId, validId } from "../../middleware/sanitize.js";
import { FilePermission, FileRecord, FileVersion, Folder } from "../../models/Storage.js";
import { CompanySettings } from "../../models/System.js";
import { Department } from "../../models/Organization.js";
import { Project } from "../../models/Work.js";
import { User, EmployeeProfile } from "../../models/User.js";
import { getStorage } from "../../services/storage/index.js";
import { blockedExtension } from "../../services/storage/storage.js";
import { canAccessFile, canAccessFolder, ensureDefaultFolders, folderAncestors, serializeFile } from "./files.service.js";

const oid = (v: unknown) => (v ? String((v as any)._id ?? v) : "");

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Math.max(env.maxFileMb, 100) * 1024 * 1024 }, // hard cap; per-company limit enforced in handler
});

/** Approximate PDF page count (counts /Type /Page objects; exact for typical producer layouts). */
export function countPdfPages(buf: Buffer, mimeType: string, name: string): number {
  if (!mimeType.includes("pdf") && !name.toLowerCase().endsWith(".pdf")) return 0;
  const text = buf.toString("latin1");
  const matches = text.match(/\/Type\s*\/Page(?![A-Za-z])/g);
  return matches ? Math.min(matches.length, 10000) : 0;
}

export function sanitizeName(name: string) {
  return name.replace(/[/\\]/g, "_").replace(/\0/g, "").trim().slice(0, 255) || "unnamed";
}
export function checkUpload(name: string, size: number, maxMb: number) {
  if (size > maxMb * 1024 * 1024) throw new ApiError(413, "FILE_TOO_LARGE", `File exceeds ${maxMb} MB limit`);
  if (blockedExtension(name) && process.env.ALLOW_EXECUTABLE_UPLOADS !== "true") throw badRequest("Executable file types are not allowed");
}
export async function companyMaxMb() {
  const s = await CompanySettings.findOne({ key: "company" }).lean();
  return s?.uploadMaxMb || env.maxFileMb;
}
export async function quotaCheck(incoming: number) {
  const s = await CompanySettings.findOne({ key: "company" }).lean();
  const quota = s?.storageQuotaBytes || 0;
  if (!quota) return;
  const agg = await FileRecord.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: null, total: { $sum: "$size" } } }]);
  const used = agg[0]?.total ?? 0;
  if (used + incoming > quota) throw new ApiError(413, "QUOTA_EXCEEDED", "Company storage quota exceeded");
}

async function hasExplicitGrant(ctx: AuthUserContext, targetType: "file" | "folder", targets: any[], need: "download" | "edit" | "delete") {
  const RANK: Record<string, number> = { view: 1, download: 2, edit: 3, delete: 4 };
  const grants = await FilePermission.find({ targetType, target: { $in: targets }, $and: [{ $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] }] }).lean();
  for (const g of grants) {
    if (RANK[g.access] < RANK[need]) continue;
    if (g.granteeType === "company") return true;
    if (g.granteeType === "user" && oid(g.grantee) === ctx.id) return true;
    if (g.granteeType === "department" && oid(g.grantee) === ctx.departmentId) return true;
    if (g.granteeType === "project" && oid(g.grantee) && (await isProjectMember(oid(g.grantee), ctx.id))) return true;
  }
  return false;
}

async function canEditFile(ctx: AuthUserContext, file: any): Promise<boolean> {
  if (isSuperAdmin(ctx) || oid(file.uploadedBy) === ctx.id) return true;
  if (isAdminLike(ctx)) return true;
  const folderIds = await folderAncestors(file.folder ? oid(file.folder) : null);
  if (await hasExplicitGrant(ctx, "file", [file._id], "edit")) return true;
  if (folderIds.length && (await hasExplicitGrant(ctx, "folder", folderIds, "edit"))) return true;
  return canAccessFile(ctx, file, "edit");
}
async function canManageFolder(ctx: AuthUserContext, folder: any): Promise<boolean> {
  if (isSuperAdmin(ctx) || oid(folder.createdBy) === ctx.id) return true;
  if (isAdminLike(ctx)) return true;
  if (folder.department && (await isDepartmentHead(oid(folder.department), ctx.id))) return true;
  if (folder.project) {
    const { projectMember } = await import("../../lib/access.js");
    const m = await projectMember(oid(folder.project), ctx.id);
    if (m && ["owner", "manager"].includes(m.role)) return true;
  }
  return hasExplicitGrant(ctx, "folder", [folder._id], "edit");
}
async function canTrashFile(ctx: AuthUserContext, file: any): Promise<boolean> {
  if (isSuperAdmin(ctx) || oid(file.uploadedBy) === ctx.id) return true;
  if (hasPermission(ctx, "files.delete")) return canAccessFile(ctx, file, "view") || isAdminLike(ctx);
  return hasExplicitGrant(ctx, "file", [file._id], "delete");
}

function serializeFolder(f: any, summaries?: Map<string, any>) {
  return {
    id: String(f._id), name: f.name, parent: f.parent ? String(f.parent._id ?? f.parent) : null,
    department: f.department ? String(f.department._id ?? f.department) : null,
    project: f.project ? String(f.project._id ?? f.project) : null,
    visibility: f.visibility, isSystem: !!f.isSystem,
    createdBy: f.createdBy ? (summaries ? withSummary(f.createdBy, summaries) : { id: oid(f.createdBy) }) : null,
    createdAt: f.createdAt, updatedAt: f.updatedAt,
  };
}
async function serializeFolders(list: any[]) {
  const summaries = await userSummaryMap(list.map((f) => oid(f.createdBy)));
  return list.map((f) => serializeFolder(f, summaries));
}
async function populateFile(f: any) {
  const populated = await FileRecord.findById(f._id)
    .populate({ path: "uploadedBy", select: "email" })
    .populate({ path: "folder", select: "name" })
    .populate({ path: "department", select: "name" })
    .populate({ path: "project", select: "name" })
    .lean();
  return populated ?? f;
}
async function serializeFiles(list: any[]) {
  const populated = await Promise.all(list.map((f) => populateFile(f)));
  return populated.map((f: any) => {
    const s = serializeFile(f);
    if (f.department && typeof f.department === "object") s.department = { id: String(f.department._id), name: f.department.name };
    if (f.project && typeof f.project === "object") s.project = { id: String(f.project._id), name: f.project.name };
    return s;
  });
}

async function resolveFolderForWrite(ctx: AuthUserContext, folderId?: string | null) {
  if (!folderId) return null;
  const folder = await Folder.findById(assertId(folderId, "folder id")).lean();
  if (!folder || folder.deletedAt) throw notFound("Folder not found");
  if (!(await canAccessFolder(ctx, folder, "view"))) throw forbidden("No access to that folder");
  return folder;
}

// ================= FOLDERS =================
export const foldersRouter = Router();
foldersRouter.use(authenticate);

foldersRouter.get("/", asyncHandler(async (req, res) => {
  if (req.query.parent === undefined && !req.query.trash) {
    await ensureDefaultFolders(req.auth!.id).catch((e) => console.error("[folders] ensure defaults", e));
  }
  const parent = req.query.parent === "root" || req.query.parent === "" ? null : req.query.parent ? assertId(req.query.parent, "parent id") : null;
  const trash = req.query.trash === "true";
  const filter: Record<string, unknown> = trash ? { deletedAt: { $ne: null } } : { deletedAt: null, parent };
  const docs = await Folder.find(filter).sort({ name: 1 }).lean();
  const visible: any[] = [];
  for (const f of docs) {
    if (trash ? (oid(f.createdBy) === req.auth!.id || hasPermission(req.auth!, "files.delete") || isAdminLike(req.auth!)) : await canAccessFolder(req.auth!, f)) visible.push(f);
  }
  ok(res, await serializeFolders(visible));
}));

foldersRouter.get("/:id/contents", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "folder id");
  const folder = await Folder.findById(id).lean();
  if (!folder) throw notFound("Folder not found");
  if (folder.deletedAt) throw notFound("Folder is in trash");
  if (!(await canAccessFolder(req.auth!, folder))) throw forbidden("Folder not accessible");
  const [subfolders, files] = await Promise.all([
    Folder.find({ parent: id, deletedAt: null }).sort({ name: 1 }).lean(),
    FileRecord.find({ folder: id, deletedAt: null }).sort({ name: 1 }).lean(),
  ]);
  const visibleFolders = [];
  for (const f of subfolders) if (await canAccessFolder(req.auth!, f)) visibleFolders.push(f);
  const visibleFiles = [];
  for (const f of files) if (await canAccessFile(req.auth!, f)) visibleFiles.push(f);
  ok(res, { folder: serializeFolder(folder), folders: await serializeFolders(visibleFolders), files: await serializeFiles(visibleFiles) });
}));

foldersRouter.post("/", requirePermission("files.upload"), asyncHandler(async (req, res) => {
  const data = z.object({
    name: z.string().min(1).max(255), parentId: z.string().optional().nullable(),
    departmentId: z.string().optional().nullable(), projectId: z.string().optional().nullable(),
    visibility: z.enum(["private", "company", "department", "project"]).optional(),
  }).parse(req.body);
  let parent: any = null;
  if (data.parentId) parent = await resolveFolderForWrite(req.auth!, data.parentId);
  if (data.projectId) {
    const p = await Project.findById(assertId(data.projectId, "project id")).lean();
    if (!p || !(await canViewProject(req.auth!, p))) throw forbidden("No access to that project");
  }
  const folder = await Folder.create({
    name: sanitizeName(data.name), parent: parent?._id ?? undefined,
    department: data.departmentId ?? parent?.department ?? undefined,
    project: data.projectId ?? parent?.project ?? undefined,
    visibility: data.visibility ?? parent?.visibility ?? "private",
    createdBy: req.auth!.id,
  });
  await auditFor(req, "folder.created", "Folder", folder._id, { name: folder.name });
  ok(res, { folder: serializeFolder(folder.toObject()) }, 201);
}));

foldersRouter.patch("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "folder id");
  const folder = await Folder.findById(id).lean();
  if (!folder || folder.deletedAt) throw notFound("Folder not found");
  if (!(await canManageFolder(req.auth!, folder))) throw forbidden("Only the folder creator, department head, project manager or admin can modify this folder");
  const data = z.object({ name: z.string().min(1).max(255).optional(), parentId: z.string().optional().nullable(), visibility: z.enum(["private", "company", "department", "project"]).optional() }).parse(req.body);
  const update: Record<string, unknown> = { updatedAt: new Date() };
  if (data.name !== undefined) update.name = sanitizeName(data.name);
  if (data.visibility !== undefined) update.visibility = data.visibility;
  if (data.parentId !== undefined) {
    if (data.parentId) {
      const ancestors = await folderAncestors(data.parentId);
      if (ancestors.includes(id)) throw badRequest("Cannot move a folder into itself");
      const parent = await resolveFolderForWrite(req.auth!, data.parentId);
      update.parent = parent?._id;
    } else update.parent = null;
  }
  await Folder.updateOne({ _id: id }, update);
  await auditFor(req, "folder.updated", "Folder", id, {});
  ok(res, { folder: serializeFolder(await Folder.findById(id).lean()) });
}));

foldersRouter.delete("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "folder id");
  const folder = await Folder.findById(id).lean();
  if (!folder) throw notFound("Folder not found");
  if (!(await canManageFolder(req.auth!, folder)) && !hasPermission(req.auth!, "files.delete")) throw forbidden();
  if (folder.isSystem) throw forbidden("System folders cannot be deleted");
  await Folder.updateOne({ _id: id }, { deletedAt: new Date() });
  await auditFor(req, "folder.deleted", "Folder", id, {});
  ok(res, { deleted: true });
}));
foldersRouter.post("/:id/restore", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "folder id");
  const folder = await Folder.findById(id).lean();
  if (!folder) throw notFound("Folder not found");
  if (!(await canManageFolder(req.auth!, folder))) throw forbidden();
  await Folder.updateOne({ _id: id }, { deletedAt: null });
  ok(res, { restored: true });
}));

const shareSchema = z.object({
  granteeType: z.enum(["user", "department", "project", "company"]),
  granteeId: z.string().optional().nullable(),
  access: z.enum(["view", "download", "edit", "delete"]).default("view"),
  expiresAt: z.string().optional().nullable(),
});
async function createShare(req: any, targetType: "file" | "folder", targetId: string) {
  const data = shareSchema.parse(req.body);
  if (data.granteeType !== "company" && !data.granteeId) throw badRequest("granteeId required");
  if (data.granteeId) assertId(data.granteeId, "grantee id");
  if (data.granteeType === "user" && !(await User.findById(data.granteeId).lean())) throw badRequest("User not found");
  if (data.granteeType === "department" && !(await Department.findById(data.granteeId).lean())) throw badRequest("Department not found");
  if (data.granteeType === "project" && !(await Project.findById(data.granteeId).lean())) throw badRequest("Project not found");
  const share = await FilePermission.create({
    targetType, target: targetId, granteeType: data.granteeType, grantee: data.granteeId ?? undefined,
    access: data.access, grantedBy: req.auth.id, expiresAt: data.expiresAt ? new Date(data.expiresAt) : undefined,
  });
  await auditFor(req, `${targetType}.shared`, targetType === "file" ? "File" : "Folder", targetId, { granteeType: data.granteeType, granteeId: data.granteeId ?? null, access: data.access });
  if (data.granteeType === "user" && data.granteeId && data.granteeId !== req.auth.id) {
    await notify(data.granteeId, { type: "file_shared", title: "A file was shared with you", actor: req.auth.id, entityType: targetType, entityId: targetId, prefKey: "files" });
  }
  return share;
}
const serShare = (s: any) => ({ id: String(s._id), targetType: s.targetType, target: String(s.target), granteeType: s.granteeType, grantee: s.grantee ? String(s.grantee._id ?? s.grantee) : null, access: s.access, expiresAt: s.expiresAt ?? null, grantedBy: String(s.grantedBy?._id ?? s.grantedBy), createdAt: s.createdAt });

foldersRouter.post("/:id/share", requirePermission("files.share"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "folder id");
  const folder = await Folder.findById(id).lean();
  if (!folder) throw notFound("Folder not found");
  if (!(await canManageFolder(req.auth!, folder))) throw forbidden();
  const share = await createShare(req, "folder", id);
  ok(res, { share: serShare(share.toObject()) }, 201);
}));
foldersRouter.get("/:id/shares", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "folder id");
  const folder = await Folder.findById(id).lean();
  if (!folder || !(await canManageFolder(req.auth!, folder))) throw forbidden();
  const shares = await FilePermission.find({ targetType: "folder", target: id }).lean();
  ok(res, shares.map(serShare));
}));

// ================= FILES =================
export const filesRouter = Router();
filesRouter.use(authenticate);

filesRouter.get("/", requirePermission("files.view"), asyncHandler(async (req, res) => {
  const trash = req.query.trash === "true";
  const filter: Record<string, unknown> = trash ? { deletedAt: { $ne: null } } : { deletedAt: null };
  if (req.query.folderId && req.query.folderId !== "root") filter.folder = assertId(req.query.folderId, "folder id");
  if (req.query.folderId === "root") filter.folder = null;
  if (req.query.project) filter.project = assertId(req.query.project, "project id");
  if (req.query.department) filter.department = assertId(req.query.department, "department id");
  if (req.query.search) filter.name = new RegExp(escapeRegex(String(req.query.search)), "i");
  if (req.query.uploadedBy) filter.uploadedBy = assertId(req.query.uploadedBy, "uploader id");
  const sort: Record<string, 1 | -1> = { createdAt: -1 };
  if (req.query.sort === "name") { sort.createdAt = undefined as any; sort.name = 1; }
  if (req.query.sort === "size") { sort.createdAt = undefined as any; sort.size = -1; }
  const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit ?? "100"), 10) || 100));
  const docs = await FileRecord.find(filter).sort(sort).limit(limit).lean();
  const visible: any[] = [];
  for (const f of docs) {
    if (trash) {
      if (oid(f.uploadedBy) === req.auth!.id || hasPermission(req.auth!, "files.delete") || isAdminLike(req.auth!)) visible.push(f);
    } else if (await canAccessFile(req.auth!, f)) visible.push(f);
  }
  ok(res, await serializeFiles(visible));
}));

filesRouter.post("/upload", requirePermission("files.upload"), upload.single("file"), asyncHandler(async (req, res) => {
  if (!req.file) throw badRequest("No file uploaded (field name: file)");
  const maxMb = await companyMaxMb();
  checkUpload(req.file.originalname, req.file.size, maxMb);
  await quotaCheck(req.file.size);
  const folderId = req.body.folderId && req.body.folderId !== "null" ? String(req.body.folderId) : null;
  const folder = folderId ? await resolveFolderForWrite(req.auth!, folderId) : null;
  const projectId = req.body.projectId ? assertId(req.body.projectId, "project id") : (folder?.project ? oid(folder.project) : null);
  if (projectId) {
    const p = await Project.findById(projectId).lean();
    if (!p || !(await canViewProject(req.auth!, p))) throw forbidden("No access to that project");
  }
  const departmentId = req.body.departmentId ? assertId(req.body.departmentId, "department id") : (folder?.department ? oid(folder.department) : req.auth!.departmentId ?? null);
  const visibility = (["private", "company", "department", "project"].includes(String(req.body.visibility)) ? String(req.body.visibility) : null)
    ?? (projectId ? "project" : folder?.visibility && folder.visibility !== "private" ? folder.visibility : departmentId && folder?.visibility === "department" ? "department" : "private");
  const name = sanitizeName(req.file.originalname);
  const key = `files/${randomUUID()}/${name}`;
  let stored;
  try {
    stored = await getStorage().put(key, req.file.buffer, req.file.mimetype);
  } catch (e) {
    throw new ApiError(503, "STORAGE_UNAVAILABLE", `Storage provider unavailable: ${e instanceof Error ? e.message : "unknown error"}`);
  }
  const file = await FileRecord.create({
    name, originalName: req.file.originalname, mimeType: req.file.mimetype || "application/octet-stream",
    size: req.file.size, checksum: stored.checksum, storageProvider: getStorage().name, storageKey: stored.key,
    pdfPages: countPdfPages(req.file.buffer, req.file.mimetype || "", req.file.originalname),
    folder: folder?._id ?? undefined, uploadedBy: req.auth!.id,
    department: departmentId ?? undefined, project: projectId ?? undefined, visibility, version: 1,
  });
  await FileVersion.create({ file: file._id, version: 1, storageProvider: getStorage().name, storageKey: stored.key, size: file.size, mimeType: file.mimeType, checksum: stored.checksum, uploadedBy: req.auth!.id });
  await auditFor(req, "file.uploaded", "File", file._id, { name, size: file.size, visibility });
  const populated = await populateFile(file.toObject());
  ok(res, { file: serializeFile(populated) }, 201);
}));

filesRouter.get("/:id", requirePermission("files.view"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "file id");
  const file = await FileRecord.findById(id).lean();
  if (!file) throw notFound("File not found");
  if (file.deletedAt) {
    if (!(oid(file.uploadedBy) === req.auth!.id || hasPermission(req.auth!, "files.delete") || isAdminLike(req.auth!))) throw notFound("File not found");
  } else if (!(await canAccessFile(req.auth!, file))) throw forbidden("No access to this file");
  const populated = await populateFile(file);
  const versions = await FileVersion.find({ file: id }).sort({ version: -1 }).lean();
  const summaries = await userSummaryMap(versions.map((v) => String(v.uploadedBy)));
  ok(res, {
    file: serializeFile(populated),
    versions: versions.map((v) => ({ id: String(v._id), version: v.version, size: v.size, mimeType: v.mimeType, uploadedBy: withSummary(v.uploadedBy, summaries), createdAt: v.createdAt, note: v.note ?? "" })),
  });
}));

filesRouter.get("/:id/download-url", requirePermission("files.view"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "file id");
  const file = await FileRecord.findById(id).lean();
  if (!file || file.deletedAt) throw notFound("File not found");
  if (!(await canAccessFile(req.auth!, file, "download"))) throw forbidden("No download access to this file");
  const url = await getStorage().signedUrl(file.storageKey, 300).catch(() => null);
  if (url) return ok(res, { mode: "signed", url, expiresInSeconds: 300, fileName: file.name });
  ok(res, { mode: "stream", url: `/api/files/${id}/download`, expiresInSeconds: null, fileName: file.name });
}));

filesRouter.get("/:id/download", requirePermission("files.view"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "file id");
  const file = await FileRecord.findById(id).lean();
  if (!file || file.deletedAt) throw notFound("File not found");
  const preview = req.query.preview === "1";
  if (preview) {
    if (!(await canAccessFile(req.auth!, file, "view"))) throw forbidden("No access to this file");
  } else {
    const allowed = await canAccessFile(req.auth!, file, "download");
    const roleMayDownload = hasPermission(req.auth!, "files.download");
    const grantMay = await hasExplicitGrant(req.auth!, "file", [file._id, ...(await folderAncestors(file.folder ? oid(file.folder) : null))], "download").catch(() => false);
    if (!allowed || (!roleMayDownload && !grantMay && !isSuperAdmin(req.auth!))) throw forbidden("No download access to this file");
  }
  let buf: Buffer;
  try { buf = await getStorage().get(file.storageKey); }
  catch { throw new ApiError(503, "STORAGE_UNAVAILABLE", "Storage provider unavailable — file could not be retrieved"); }
  await auditFor(req, preview ? "file.previewed" : "file.downloaded", "File", file._id, {});
  res.setHeader("Content-Type", file.mimeType || "application/octet-stream");
  res.setHeader("Content-Disposition", `${preview ? "inline" : "attachment"}; filename="${encodeURIComponent(file.originalName)}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.send(buf);
}));

filesRouter.post("/:id/versions", requirePermission("files.upload"), upload.single("file"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "file id");
  if (!req.file) throw badRequest("No file uploaded (field name: file)");
  const file = await FileRecord.findById(id).lean();
  if (!file || file.deletedAt) throw notFound("File not found");
  if (!(await canEditFile(req.auth!, file))) throw forbidden("Only the uploader or editors can add a new version");
  checkUpload(req.file.originalname, req.file.size, await companyMaxMb());
  await quotaCheck(req.file.size);
  const name = sanitizeName(req.file.originalname);
  const key = `files/${randomUUID()}/${name}`;
  let stored;
  try { stored = await getStorage().put(key, req.file.buffer, req.file.mimetype || file.mimeType); }
  catch (e) { throw new ApiError(503, "STORAGE_UNAVAILABLE", `Storage provider unavailable: ${e instanceof Error ? e.message : "unknown"}`); }
  const version = file.version + 1;
  await FileVersion.create({ file: file._id, version, storageProvider: getStorage().name, storageKey: stored.key, size: req.file.size, mimeType: req.file.mimetype || file.mimeType, checksum: stored.checksum, uploadedBy: req.auth!.id, note: String(req.body.note ?? "") });
  await FileRecord.updateOne({ _id: id }, { version, storageKey: stored.key, size: req.file.size, checksum: stored.checksum, mimeType: req.file.mimetype || file.mimeType, name, pdfPages: countPdfPages(req.file.buffer, req.file.mimetype || file.mimeType, name), updatedAt: new Date() });
  await auditFor(req, "file.version_uploaded", "File", id, { version });
  ok(res, { file: serializeFile(await populateFile(await FileRecord.findById(id).lean())), version }, 201);
}));

filesRouter.post("/:id/versions/:version/restore", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "file id");
  const versionNum = parseInt(req.params.version, 10);
  if (!versionNum || versionNum < 1) throw badRequest("Invalid version");
  const file = await FileRecord.findById(id).lean();
  if (!file) throw notFound("File not found");
  if (!(await canEditFile(req.auth!, file))) throw forbidden();
  const target = await FileVersion.findOne({ file: id, version: versionNum }).lean();
  if (!target) throw notFound("Version not found");
  let buf: Buffer;
  try { buf = await getStorage().get(target.storageKey); } catch { throw new ApiError(503, "STORAGE_UNAVAILABLE", "Storage provider unavailable"); }
  const key = `files/${randomUUID()}/${sanitizeName(file.name)}`;
  const restored = await getStorage().put(key, buf, target.mimeType);
  const newVersion = file.version + 1;
  await FileVersion.create({ file: file._id, version: newVersion, storageProvider: getStorage().name, storageKey: restored.key, size: target.size, mimeType: target.mimeType, checksum: target.checksum, uploadedBy: req.auth!.id, note: `Restored from v${versionNum}` });
  await FileRecord.updateOne({ _id: id }, { version: newVersion, storageKey: restored.key, size: target.size, checksum: target.checksum, updatedAt: new Date() });
  await auditFor(req, "file.version_restored", "File", id, { fromVersion: versionNum, newVersion });
  ok(res, { version: newVersion });
}));

filesRouter.patch("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "file id");
  const file = await FileRecord.findById(id).lean();
  if (!file || file.deletedAt) throw notFound("File not found");
  if (!(await canEditFile(req.auth!, file))) throw forbidden("Only the uploader or editors can modify this file");
  const data = z.object({ name: z.string().min(1).max(255).optional(), folderId: z.string().optional().nullable(), visibility: z.enum(["private", "company", "department", "project"]).optional() }).parse(req.body);
  const update: Record<string, unknown> = { updatedAt: new Date() };
  if (data.name !== undefined) update.name = sanitizeName(data.name);
  if (data.visibility !== undefined) update.visibility = data.visibility;
  if (data.folderId !== undefined) {
    if (data.folderId) { const folder = await resolveFolderForWrite(req.auth!, data.folderId); update.folder = folder?._id; }
    else update.folder = null;
  }
  await FileRecord.updateOne({ _id: id }, update);
  await auditFor(req, "file.updated", "File", id, { fields: Object.keys(data) });
  ok(res, { file: serializeFile(await populateFile(await FileRecord.findById(id).lean())) });
}));

filesRouter.post("/:id/copy", requirePermission("files.view"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "file id");
  const file = await FileRecord.findById(id).lean();
  if (!file || file.deletedAt) throw notFound("File not found");
  if (!(await canAccessFile(req.auth!, file, "view"))) throw forbidden();
  const { folderId } = z.object({ folderId: z.string().optional().nullable() }).parse(req.body ?? {});
  const folder = folderId ? await resolveFolderForWrite(req.auth!, folderId) : null;
  let buf: Buffer;
  try { buf = await getStorage().get(file.storageKey); } catch { throw new ApiError(503, "STORAGE_UNAVAILABLE", "Storage provider unavailable"); }
  const key = `files/${randomUUID()}/${sanitizeName(file.name)}`;
  const copied = await getStorage().put(key, buf, file.mimeType);
  const copy = await FileRecord.create({
    name: file.name, originalName: file.originalName, mimeType: file.mimeType, size: file.size, checksum: file.checksum,
    storageProvider: getStorage().name, storageKey: copied.key, pdfPages: file.pdfPages ?? 0, folder: folder?._id ?? file.folder, uploadedBy: req.auth!.id,
    department: file.department, project: file.project, visibility: file.visibility, version: 1,
  });
  await FileVersion.create({ file: copy._id, version: 1, storageProvider: getStorage().name, storageKey: copied.key, size: file.size, mimeType: file.mimeType, checksum: file.checksum, uploadedBy: req.auth!.id, note: `Copied from ${String(file._id)}` });
  await auditFor(req, "file.copied", "File", copy._id, { source: id });
  ok(res, { file: serializeFile(await populateFile(copy.toObject())) }, 201);
}));

filesRouter.delete("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "file id");
  const file = await FileRecord.findById(id).lean();
  if (!file) throw notFound("File not found");
  const permanent = req.query.permanent === "true";
  if (!permanent) {
    if (file.deletedAt) throw badRequest("File is already in trash. Use purge to delete permanently.");
    if (!(await canTrashFile(req.auth!, file))) throw forbidden("Only the uploader or users with files.delete can move this file to trash");
    // Google Drive sync: trashing in the app also trashes the object(s) in Drive,
    // so the file disappears from the Drive folder too (restore brings it back).
    if (file.storageProvider === "google-drive") {
      const storage = getStorage();
      if (storage.trash) {
        const versions = await FileVersion.find({ file: id }).select("storageKey").lean();
        const keys = [...new Set([file.storageKey, ...versions.map((v: any) => v.storageKey)].filter(Boolean))];
        try { for (const k of keys) await storage.trash(String(k)); }
        catch (e) { throw new ApiError(503, "STORAGE_UNAVAILABLE", `Could not delete from Google Drive: ${e instanceof Error ? e.message : "unknown error"}`); }
      }
    }
    await FileRecord.updateOne({ _id: id }, { deletedAt: new Date(), deletedBy: req.auth!.id });
    await auditFor(req, "file.trashed", "File", id, {});
    return ok(res, { trashed: true });
  }
  if (!hasPermission(req.auth!, "files.delete") && !isAdminLike(req.auth!)) throw forbidden("files.delete required to purge");
  if (!file.deletedAt && oid(file.uploadedBy) !== req.auth!.id && !isAdminLike(req.auth!)) throw forbidden("Move the file to trash first, or be the uploader/admin");
  await purgeFile(req);
  ok(res, { purged: true });
}));
async function purgeFile(req: any) {
  const id = req.params.id;
  const file = await FileRecord.findById(id).lean();
  if (!file) return;
  const versions = await FileVersion.find({ file: id }).lean();
  const keys = new Set([file.storageKey, ...versions.map((v) => v.storageKey)]);
  for (const k of keys) await getStorage().delete(k).catch(() => undefined);
  await FileVersion.deleteMany({ file: id });
  await FilePermission.deleteMany({ targetType: "file", target: id });
  await FileRecord.deleteOne({ _id: id });
  await auditFor(req, "file.purged", "File", id, { name: file.name });
}
filesRouter.post("/:id/purge", requirePermission("files.delete"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "file id");
  const file = await FileRecord.findById(id).lean();
  if (!file) throw notFound("File not found");
  if (!file.deletedAt) throw badRequest("Move the file to trash before purging");
  await purgeFile(req);
  ok(res, { purged: true });
}));
filesRouter.post("/:id/restore", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "file id");
  const file = await FileRecord.findById(id).lean();
  if (!file) throw notFound("File not found");
  if (!(await canTrashFile(req.auth!, file))) throw forbidden();
  if ((file as any).purgedAt) throw badRequest("This file was permanently deleted and cannot be restored");
  if (file.storageProvider === "google-drive") {
    const storage = getStorage();
    if (storage.restore) {
      const versions = await FileVersion.find({ file: id }).select("storageKey").lean();
      const keys = [...new Set([file.storageKey, ...versions.map((v: any) => v.storageKey)].filter(Boolean))];
      try { for (const k of keys) await storage.restore(String(k)); }
      catch (e) { throw new ApiError(503, "STORAGE_UNAVAILABLE", `Could not restore from Google Drive: ${e instanceof Error ? e.message : "unknown error"}`); }
    }
  }
  await FileRecord.updateOne({ _id: id }, { deletedAt: null, deletedBy: null });
  await auditFor(req, "file.restored", "File", id, {});
  ok(res, { restored: true });
}));

filesRouter.post("/:id/share", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "file id");
  const file = await FileRecord.findById(id).lean();
  if (!file) throw notFound("File not found");
  if (!(await canEditFile(req.auth!, file))) throw forbidden("Only the uploader or editors can share this file");
  // Owners may always share their own uploads; sharing others' files requires files.share.
  const isOwner = oid(file.uploadedBy) === req.auth!.id;
  if (!isOwner && !isAdminLike(req.auth!) && !hasPermission(req.auth!, "files.share")) throw forbidden("files.share required to share files you did not upload");
  const share = await createShare(req, "file", id);
  ok(res, { share: serShare(share.toObject()) }, 201);
}));
filesRouter.get("/:id/shares", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "file id");
  const file = await FileRecord.findById(id).lean();
  if (!file || !(await canEditFile(req.auth!, file))) throw forbidden();
  const shares = await FilePermission.find({ targetType: "file", target: id }).lean();
  ok(res, shares.map(serShare));
}));
async function deleteShare(req: any, res: any, targetType: string) {
  const targetId = assertId(req.params.id, "target id");
  const shareId = assertId(req.params.shareId, "share id");
  const share = await FilePermission.findOne({ _id: shareId, targetType, target: targetId }).lean();
  if (!share) throw notFound("Share not found");
  await FilePermission.deleteOne({ _id: shareId });
  await auditFor(req, "share.revoked", targetType === "file" ? "File" : "Folder", targetId, { shareId });
  ok(res, { revoked: true });
}
filesRouter.delete("/:id/shares/:shareId", asyncHandler(async (req, res) => deleteShare(req, res, "file")));
foldersRouter.delete("/:id/shares/:shareId", asyncHandler(async (req, res) => deleteShare(req, res, "folder")));

// ================= STORAGE DASHBOARD =================
export const storageRouter = Router();
storageRouter.use(authenticate);

const mimeCategory = (m: string) =>
  m.startsWith("image/") ? "images" : m.startsWith("video/") ? "video" : m.startsWith("audio/") ? "audio" :
  ["application/pdf"].includes(m) || m.startsWith("text/") || m.includes("document") || m.includes("spreadsheet") || m.includes("presentation") || m.includes("officedocument") ? "documents" : "other";

storageRouter.get("/dashboard", requirePermission("storage.view", "files.view"), asyncHandler(async (req, res) => {
  const settings = await CompanySettings.findOne({ key: "company" }).lean();
  const [activeAgg, trashAgg, byTypeRows, byDept, byProject, recent, largest, fileCount, folderCount] = await Promise.all([
    FileRecord.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: null, total: { $sum: "$size" }, count: { $sum: 1 } } }]),
    FileRecord.aggregate([{ $match: { deletedAt: { $ne: null } } }, { $group: { _id: null, total: { $sum: "$size" }, count: { $sum: 1 } } }]),
    FileRecord.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: "$mimeType", total: { $sum: "$size" }, count: { $sum: 1 } } }]),
    FileRecord.aggregate([{ $match: { deletedAt: null, department: { $ne: null } } }, { $group: { _id: "$department", total: { $sum: "$size" }, count: { $sum: 1 } } }]),
    FileRecord.aggregate([{ $match: { deletedAt: null, project: { $ne: null } } }, { $group: { _id: "$project", total: { $sum: "$size" }, count: { $sum: 1 } } }]),
    FileRecord.find({ deletedAt: null }).sort({ createdAt: -1 }).limit(10).lean(),
    FileRecord.find({ deletedAt: null }).sort({ size: -1 }).limit(10).lean(),
    FileRecord.countDocuments({ deletedAt: null }),
    Folder.countDocuments({ deletedAt: null }),
  ]);
  const used = activeAgg[0]?.total ?? 0;
  const storage = getStorage();
  const usage = await storage.usage().catch((e) => ({ usedBytes: null, quotaBytes: null, provider: storage.name, available: false, error: String(e) }));
  const health = await storage.health().catch((e) => ({ ok: false, message: String(e) }));
  const deptIds = byDept.map((r: any) => String(r._id));
  const depts = deptIds.length ? await Department.find({ _id: { $in: deptIds } }).select("name").lean() : [];
  const deptMap = new Map(depts.map((d: any) => [String(d._id), d.name]));
  const projIds = byProject.map((r: any) => String(r._id));
  const projs = projIds.length ? await Project.find({ _id: { $in: projIds } }).select("name").lean() : [];
  const projMap = new Map(projs.map((p: any) => [String(p._id), p.name]));
  const byType: Record<string, { bytes: number; count: number }> = {};
  for (const r of byTypeRows as any[]) {
    const c = mimeCategory(String(r._id));
    byType[c] = byType[c] ?? { bytes: 0, count: 0 };
    byType[c].bytes += r.total; byType[c].count += r.count;
  }
  const visibleRecent = [], visibleLargest = [];
  for (const f of recent) if (isSuperAdmin(req.auth!) || (await canAccessFile(req.auth!, f))) visibleRecent.push(f);
  for (const f of largest) if (isSuperAdmin(req.auth!) || (await canAccessFile(req.auth!, f))) visibleLargest.push(f);
  ok(res, {
    provider: storage.name,
    providerAvailable: health.ok,
    providerMessage: health.ok ? undefined : (health as any).message,
    usedBytes: used,
    providerUsedBytes: usage.usedBytes,
    quotaBytes: settings?.storageQuotaBytes || usage.quotaBytes || 0,
    availableBytes: settings?.storageQuotaBytes ? Math.max(0, settings.storageQuotaBytes - used) : null,
    trashBytes: trashAgg[0]?.total ?? 0,
    trashCount: trashAgg[0]?.count ?? 0,
    fileCount, folderCount,
    byType,
    byDepartment: byDept.map((r: any) => ({ department: deptMap.get(String(r._id)) ?? String(r._id), id: String(r._id), bytes: r.total, count: r.count })),
    byProject: byProject.map((r: any) => ({ project: projMap.get(String(r._id)) ?? String(r._id), id: String(r._id), bytes: r.total, count: r.count })),
    recentUploads: await serializeFiles(visibleRecent),
    largestFiles: await serializeFiles(visibleLargest),
    uploadMaxMb: settings?.uploadMaxMb ?? env.maxFileMb,
  });
}));
storageRouter.post("/retention/run", requirePermission("storage.manage"), asyncHandler(async (req, res) => {
  const { runDriveRetentionSweep } = await import("./files.service.js");
  const result = await runDriveRetentionSweep();
  await auditFor(req, "storage.retention_sweep", "File", "", result as unknown as Record<string, unknown>);
  ok(res, result);
}));
storageRouter.get("/health", requirePermission("storage.manage"), asyncHandler(async (_req, res) => {
  const s = getStorage();
  ok(res, { provider: s.name, ...(await s.health()), usage: await s.usage() });
}));

// Re-exported for users module avatar handling consistency
export { serializeFile };
export const __internals = { canEditFile, serializeFolders, populateFile, serializeFiles, validId, EmployeeProfile };
