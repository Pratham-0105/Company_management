import { Router } from "express";
import { accessibleProjectIds, escapeRegex, visibleKnowledgeFilter, visibleTaskFilter } from "../../lib/access.js";
import { asyncHandler, ok } from "../../lib/errors.js";
import { hasPermission } from "../../lib/permissions.js";
import { authenticate } from "../../middleware/auth.js";
import { Channel, ChannelMember, ConversationMember, Message } from "../../models/Communication.js";
import { Department } from "../../models/Organization.js";
import { Project } from "../../models/Work.js";
import { Task } from "../../models/Work.js";
import { FileRecord } from "../../models/Storage.js";
import { KnowledgeDocument } from "../../models/System.js";
import { EmployeeProfile, User } from "../../models/User.js";
import { isAdminLike } from "../../lib/permissions.js";
import { canAccessFile } from "../files/files.service.js";
import { serializeKnowledge } from "../knowledge/knowledge.routes.js";
import { serializeTask } from "../tasks/tasks.routes.js";
import { serializeFile } from "../files/files.routes.js";
import { userSummaryMap } from "../../lib/userSummary.js";

export const searchRouter = Router();
searchRouter.use(authenticate);

/**
 * Permission-filtered global search. Every bucket is scoped by the same
 * visibility rules as its module — private messages/files/projects are
 * never leaked through snippets to non-members.
 */
searchRouter.get("/", asyncHandler(async (req, res) => {
  const ctx = req.auth!;
  const q = String(req.query.q ?? "").trim();
  if (q.length < 2) return ok(res, { query: q, employees: [], departments: [], projects: [], tasks: [], channels: [], files: [], documents: [], messages: [] });
  const rx = new RegExp(escapeRegex(q), "i");
  const type = String(req.query.type ?? "all");
  const want = (t: string) => type === "all" || type === t;

  const [employees, departments, projects, tasks, channels, fileDocs, documents, messages] = await Promise.all([
    (async () => {
      if (!want("employees")) return [];
      const profiles = await EmployeeProfile.find({ fullName: rx }).limit(10).lean();
      const users = await User.find({ _id: { $in: profiles.map((p) => p.user) }, status: "active" }).lean();
      const umap = new Map(users.map((u) => [String(u._id), u]));
      return profiles.filter((p) => umap.has(String(p.user))).map((p) => ({
        id: String(p.user), fullName: p.fullName, email: umap.get(String(p.user))?.email ?? "",
        avatarUrl: p.avatarUrl ?? "", designation: p.designation ?? "",
        department: p.department ? String(p.department) : null,
      }));
    })(),
    want("departments") ? Department.find({ name: rx, archivedAt: null }).limit(10).select("name code description").lean() : [],
    (async () => {
      if (!want("projects")) return [];
      const ids = await accessibleProjectIds(ctx);
      const filter: Record<string, unknown> = { name: rx, archivedAt: null };
      if (ids !== null) filter.$or = [{ _id: { $in: ids } }, ...(ctx.roleCode !== "guest" ? [{ visibility: "company" }] : [])];
      const docs = await Project.find(filter).limit(10).lean();
      return docs.map((p: any) => ({ id: String(p._id), name: p.name, code: p.code ?? "", status: p.status }));
    })(),
    (async () => {
      if (!want("tasks")) return [];
      const visible = await visibleTaskFilter(ctx);
      const docs = await Task.find({ $and: [visible, { $or: [{ title: rx }, { code: rx }, { description: rx }] }] }).limit(10).lean();
      const out = [];
      for (const t of docs) out.push(await serializeTask(t));
      return out;
    })(),
    (async () => {
      if (!want("channels")) return [];
      const mine = await ChannelMember.find({ user: ctx.id }).select("channel").lean();
      const mineSet = new Set(mine.map((m) => String(m.channel)));
      const docs = await Channel.find({ name: rx, archivedAt: null }).limit(20).lean();
      return docs.filter((ch: any) => isAdminLike(ctx) || mineSet.has(String(ch._id)) || ["public", "general"].includes(ch.type) || (ch.type === "department" && ch.department && String(ch.department) === ctx.departmentId))
        .slice(0, 10)
        .map((ch: any) => ({ id: String(ch._id), name: ch.name, type: ch.type, description: ch.description ?? "" }));
    })(),
    (async () => {
      if (!want("files")) return [];
      const docs = await FileRecord.find({ name: rx, deletedAt: null }).limit(30).lean();
      const out = [];
      for (const f of docs) {
        if (out.length >= 10) break;
        if (await canAccessFile(ctx, f)) out.push(serializeFile(f));
      }
      return out;
    })(),
    (async () => {
      if (!want("documents")) return [];
      const kbFilter = await visibleKnowledgeFilter(ctx);
      const docs = await KnowledgeDocument.find({ $and: [kbFilter, { $or: [{ title: rx }, { content: rx }] }] }).limit(10).lean();
      const summaries = await userSummaryMap(docs.map((d) => String(d.createdBy)));
      return docs.map((d) => serializeKnowledge(d, summaries));
    })(),
    (async () => {
      if (!want("messages")) return [];
      const myConvs = await ConversationMember.find({ user: ctx.id }).select("conversation").lean();
      const myChannels = await ChannelMember.find({ user: ctx.id }).select("channel").lean();
      const docs = await Message.find({
        body: rx, deletedAt: null,
        $or: [{ conversation: { $in: myConvs.map((m) => m.conversation) } }, { channel: { $in: myChannels.map((m) => m.channel) } }],
      }).sort({ createdAt: -1 }).limit(10).lean();
      const summaries = await userSummaryMap(docs.map((d) => String(d.sender)));
      return docs.map((d) => ({
        id: String(d._id), body: (d.body ?? "").slice(0, 200),
        sender: summaries.get(String(d.sender)) ?? { id: String(d.sender), fullName: "User" },
        conversation: d.conversation ? String(d.conversation) : null,
        channel: d.channel ? String(d.channel) : null, createdAt: d.createdAt,
      }));
    })(),
  ]);

  void hasPermission;
  ok(res, {
    query: q,
    employees, departments: (departments as any[]).map((d: any) => ({ id: String(d._id), name: d.name, code: d.code, description: d.description })),
    projects, tasks, channels, files: fileDocs, documents, messages,
  });
}));
