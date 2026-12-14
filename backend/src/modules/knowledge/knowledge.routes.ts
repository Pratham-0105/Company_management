import { Router } from "express";
import { z } from "zod";
import { auditFor } from "../../lib/audit.js";
import { canViewProject, escapeRegex, visibleKnowledgeFilter } from "../../lib/access.js";
import { badRequest, forbidden, notFound, ok, paginated, pageParams, asyncHandler } from "../../lib/errors.js";
import { notifyMany } from "../../lib/notify.js";
import { hasPermission, isAdminLike } from "../../lib/permissions.js";
import { userSummaryMap, withSummary } from "../../lib/userSummary.js";
import { authenticate, requirePermission } from "../../middleware/auth.js";
import { assertId } from "../../middleware/sanitize.js";
import { Announcement, KnowledgeDocument } from "../../models/System.js";
import { Project } from "../../models/Work.js";
import { User, EmployeeProfile } from "../../models/User.js";
import { serializeNotification } from "../../lib/notify.js";

const oid = (v: unknown) => (v ? String((v as any)._id ?? v) : "");

export function serializeKnowledge(d: any, summaries?: Map<string, any>) {
  return {
    id: String(d._id), title: d.title, content: d.content ?? "", kind: d.kind,
    department: d.department ? String(d.department._id ?? d.department) : null,
    project: d.project ? String(d.project._id ?? d.project) : null,
    tags: d.tags ?? [], visibility: d.visibility,
    createdBy: d.createdBy ? (summaries ? withSummary(d.createdBy, summaries) : { id: oid(d.createdBy) }) : null,
    lastEditedBy: d.lastEditedBy ? (summaries ? withSummary(d.lastEditedBy, summaries) : { id: oid(d.lastEditedBy) }) : null,
    version: d.version, versionHistory: (d.versionHistory ?? []).map((v: any) => ({ version: v.version, editedAt: v.editedAt, editedBy: v.editedBy ? String(v.editedBy._id ?? v.editedBy) : null })),
    createdAt: d.createdAt, updatedAt: d.updatedAt,
  };
}
async function canViewKnowledge(ctx: any, d: any): Promise<boolean> {
  if (isAdminLike(ctx) || oid(d.createdBy) === ctx.id) return true;
  if (d.visibility === "company") return true;
  if (d.visibility === "department" && d.department && oid(d.department) === ctx.departmentId) return true;
  return false;
}

const docSchema = z.object({
  title: z.string().min(1).max(300), content: z.string().max(200000).optional(),
  kind: z.enum(["document", "policy", "sop", "meeting_notes", "announcement_doc", "template"]).optional(),
  department: z.string().optional().nullable(), project: z.string().optional().nullable(),
  tags: z.array(z.string().max(60)).max(20).optional(),
  visibility: z.enum(["company", "department", "private"]).optional(),
});

export const knowledgeRouter = Router();
knowledgeRouter.use(authenticate);

knowledgeRouter.get("/", requirePermission("knowledge.view"), asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req);
  const base = await visibleKnowledgeFilter(req.auth!);
  const conditions: Record<string, unknown>[] = [base];
  const and: Record<string, unknown> = {};
  if (req.query.department) and.department = assertId(req.query.department, "department id");
  if (req.query.project) and.project = assertId(req.query.project, "project id");
  if (req.query.kind) and.kind = req.query.kind;
  if (Object.keys(and).length) conditions.push(and);
  const search = String(req.query.search ?? "").trim();
  if (search) conditions.push({ $or: [{ title: new RegExp(escapeRegex(search), "i") }, { content: new RegExp(escapeRegex(search), "i") }, { tags: new RegExp(escapeRegex(search), "i") }] });
  const filter = { $and: conditions };
  const [total, docs] = await Promise.all([KnowledgeDocument.countDocuments(filter), KnowledgeDocument.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit).lean()]);
  const summaries = await userSummaryMap(docs.flatMap((d) => [oid(d.createdBy), oid(d.lastEditedBy)]));
  paginated(res, docs.map((d) => serializeKnowledge(d, summaries)), total, page, limit);
}));

knowledgeRouter.post("/", requirePermission("knowledge.create"), asyncHandler(async (req, res) => {
  const data = docSchema.parse(req.body);
  if (data.project) {
    const p = await Project.findById(assertId(data.project, "project id")).lean();
    if (!p || !(await canViewProject(req.auth!, p))) throw forbidden("No access to that project");
  }
  const doc = await KnowledgeDocument.create({
    title: data.title, content: data.content ?? "", kind: data.kind ?? "document",
    department: data.department ?? undefined, project: data.project ?? undefined, tags: data.tags ?? [],
    visibility: data.visibility ?? "company", createdBy: req.auth!.id, lastEditedBy: req.auth!.id, version: 1,
    versionHistory: [{ version: 1, title: data.title, editedBy: req.auth!.id }],
  });
  await auditFor(req, "knowledge.created", "KnowledgeDocument", doc._id, { title: doc.title });
  ok(res, { document: serializeKnowledge(doc.toObject()) }, 201);
}));

knowledgeRouter.get("/:id", requirePermission("knowledge.view"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "document id");
  const doc = await KnowledgeDocument.findById(id).lean();
  if (!doc || doc.archivedAt) throw notFound("Document not found");
  if (!(await canViewKnowledge(req.auth!, doc))) throw forbidden();
  const summaries = await userSummaryMap([oid(doc.createdBy), oid(doc.lastEditedBy)]);
  ok(res, { document: serializeKnowledge(doc, summaries) });
}));

knowledgeRouter.patch("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "document id");
  const doc = await KnowledgeDocument.findById(id).lean();
  if (!doc || doc.archivedAt) throw notFound("Document not found");
  const canEdit = hasPermission(req.auth!, "knowledge.update") && (isAdminLike(req.auth!) || oid(doc.createdBy) === req.auth!.id || doc.visibility !== "private" || oid(doc.createdBy) === req.auth!.id);
  // Knowledge editors may edit company/department docs they can view; private docs only by author/admin.
  const allowed = isAdminLike(req.auth!) || (hasPermission(req.auth!, "knowledge.update") && (await canViewKnowledge(req.auth!, doc)) && (doc.visibility !== "private" || oid(doc.createdBy) === req.auth!.id));
  if (!allowed) throw forbidden("knowledge.update required (or be the author)");
  const data = docSchema.partial().parse(req.body);
  const update: Record<string, unknown> = { updatedAt: new Date(), lastEditedBy: req.auth!.id };
  let changed = false;
  for (const k of ["title", "content", "kind", "tags", "visibility"] as const) if (data[k] !== undefined) { update[k] = data[k]; changed = true; }
  if (data.department !== undefined) update.department = data.department;
  if (data.project !== undefined) update.project = data.project;
  if (changed) {
    update.version = doc.version + 1;
    const history = [...(doc.versionHistory ?? [])].slice(-19);
    history.push({ version: doc.version + 1, title: data.title ?? doc.title, editedBy: req.auth!.id as any, editedAt: new Date() } as any);
    update.versionHistory = history;
  }
  await KnowledgeDocument.updateOne({ _id: id }, update);
  const fresh = await KnowledgeDocument.findById(id).lean();
  const summaries = await userSummaryMap([oid(fresh!.createdBy), oid(fresh!.lastEditedBy)]);
  await auditFor(req, "knowledge.updated", "KnowledgeDocument", id, { version: fresh!.version });
  ok(res, { document: serializeKnowledge(fresh, summaries) });
}));

knowledgeRouter.delete("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "document id");
  const doc = await KnowledgeDocument.findById(id).lean();
  if (!doc) throw notFound("Document not found");
  if (!isAdminLike(req.auth!) && !hasPermission(req.auth!, "knowledge.delete") && oid(doc.createdBy) !== req.auth!.id) throw forbidden();
  await KnowledgeDocument.updateOne({ _id: id }, { archivedAt: new Date() });
  await auditFor(req, "knowledge.archived", "KnowledgeDocument", id, {});
  ok(res, { archived: true });
}));

// ---------- Announcements ----------
export const announcementsRouter = Router();
announcementsRouter.use(authenticate);

const serAnnouncement = (a: any, summaries?: Map<string, any>) => ({
  id: String(a._id), title: a.title, body: a.body,
  author: a.author ? (summaries ? withSummary(a.author, summaries) : { id: oid(a.author) }) : null,
  audience: a.audience, department: a.department ? String(a.department._id ?? a.department) : null,
  pinned: !!a.pinned, expiresAt: a.expiresAt ?? null, createdAt: a.createdAt,
});

announcementsRouter.get("/", asyncHandler(async (req, res) => {
  const now = new Date();
  const ors: Record<string, unknown>[] = [{ audience: "company" }];
  if (req.auth!.departmentId) ors.push({ audience: "department", department: req.auth!.departmentId });
  if (isAdminLike(req.auth!)) ors.push({ audience: "department" });
  const docs = await Announcement.find({ archivedAt: null, $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }], $and: [{ $or: ors }] }).sort({ pinned: -1, createdAt: -1 }).limit(100).lean();
  const summaries = await userSummaryMap(docs.map((d) => oid(d.author)));
  ok(res, docs.map((d) => serAnnouncement(d, summaries)));
}));
announcementsRouter.post("/", requirePermission("announcements.manage"), asyncHandler(async (req, res) => {
  const data = z.object({ title: z.string().min(1).max(300), body: z.string().min(1).max(20000), audience: z.enum(["company", "department"]).default("company"), department: z.string().optional().nullable(), pinned: z.boolean().optional(), expiresAt: z.string().optional() }).parse(req.body);
  if (data.audience === "department" && !data.department) throw badRequest("Department audience needs a department");
  const ann = await Announcement.create({ title: data.title, body: data.body, author: req.auth!.id, audience: data.audience, department: data.department ?? undefined, pinned: !!data.pinned, expiresAt: data.expiresAt ? new Date(data.expiresAt) : undefined });
  const filter: Record<string, unknown> = { status: "active" };
  if (data.audience === "department") {
    const profiles = await EmployeeProfile.find({ department: data.department }).select("user").lean();
    filter._id = { $in: profiles.map((p) => p.user) };
  }
  const recipients = (await User.find(filter).select("_id").lean()).map((u) => String(u._id));
  await notifyMany(recipients, { type: "announcement", title: `Announcement: ${data.title}`, body: data.body.slice(0, 200), actor: req.auth!.id, entityType: "announcement", entityId: ann._id, prefKey: "announcements" });
  await auditFor(req, "announcement.created", "Announcement", ann._id, { audience: data.audience });
  ok(res, { announcement: serAnnouncement(ann.toObject()) }, 201);
}));
announcementsRouter.patch("/:id", requirePermission("announcements.manage"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "announcement id");
  const data = z.object({ title: z.string().max(300).optional(), body: z.string().max(20000).optional(), pinned: z.boolean().optional() }).parse(req.body);
  const ann = await Announcement.findByIdAndUpdate(id, data, { new: true }).lean();
  if (!ann) throw notFound("Announcement not found");
  ok(res, { announcement: serAnnouncement(ann) });
}));
announcementsRouter.delete("/:id", requirePermission("announcements.manage"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "announcement id");
  await Announcement.updateOne({ _id: id }, { archivedAt: new Date() });
  await auditFor(req, "announcement.archived", "Announcement", id, {});
  ok(res, { archived: true });
}));
void serializeNotification;
