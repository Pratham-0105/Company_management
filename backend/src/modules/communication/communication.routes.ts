import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { auditFor } from "../../lib/audit.js";
import { badRequest, forbidden, notFound, ok, ApiError, asyncHandler } from "../../lib/errors.js";
import { emitToRoom } from "../../lib/realtime.js";
import { hasPermission, isAdminLike, type AuthUserContext } from "../../lib/permissions.js";
import { userSummaryMap, withSummary } from "../../lib/userSummary.js";
import { authenticate, requirePermission } from "../../middleware/auth.js";
import { assertId, validId } from "../../middleware/sanitize.js";
import { Channel, ChannelMember, Conversation, ConversationMember, Message } from "../../models/Communication.js";
import { CompanySettings } from "../../models/System.js";
import { Department } from "../../models/Organization.js";
import { markChannelRead, markConversationRead, markMessagesDelivered, requireChannelAccess, requireConversationMember, sendMessageCore, serializeMessages, oid } from "./communication.service.js";
import { EmployeeProfile } from "../../models/User.js";
import { FileRecord, FileVersion } from "../../models/Storage.js";
import { getStorage } from "../../services/storage/index.js";
import { upload as chatUploadMiddleware, checkUpload, companyMaxMb, countPdfPages, quotaCheck, sanitizeName } from "../files/files.routes.js";
import { serializeFile } from "../files/files.service.js";

const seg = (s: string) => s.replace(/[/\\]/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "unknown";

/**
 * Direct document upload from chat: creates a system file whose storage key is
 * chats/<chat>/<sender>/<uuid>/<filename> — the Google Drive provider mirrors
 * this as Company Workspace/chats/<participants>/<sender>/ folders. Nothing is
 * ever shared out of Drive itself; app permissions (membership + grants on send)
 * remain the only gate.
 */
async function uploadChatDocument(req: Request, kind: "conversation" | "channel", id: string) {
  const ctx = req.auth!;
  if (!req.file) throw badRequest("No file uploaded (field name: file)");
  let chatSegment = "";
  let senderSeg = "unknown";
  let senderDepartment: unknown = undefined;
  if (kind === "conversation") {
    await requireConversationMember(ctx, id);
    const conv = await Conversation.findById(id).lean();
    if (!conv) throw notFound("Conversation not found");
    const members = await ConversationMember.find({ conversation: id }).select("user").lean();
    const profiles = await EmployeeProfile.find({ user: { $in: members.map((m) => m.user) } }).select("user fullName department").lean();
    const byId = new Map(profiles.map((p) => [String(p.user), p]));
    const firsts = members.map((m) => seg(byId.get(String(m.user))?.fullName ?? "User").split(" ")[0]);
    const dupFirst = new Set(firsts).size !== firsts.length;
    const segOf = (uid: string) => {
      const full = seg(byId.get(uid)?.fullName ?? "User");
      return dupFirst ? full : full.split(" ")[0];
    };
    const names = members.map((m) => segOf(String(m.user))).sort((a, b) => a.localeCompare(b));
    chatSegment = conv.type === "group" && conv.name ? seg(conv.name) : names.join("&");
    senderSeg = segOf(ctx.id);
    senderDepartment = byId.get(ctx.id)?.department;
  } else {
    const { channel } = await requireChannelAccess(ctx, id);
    chatSegment = seg(channel.name);
    const profile = await EmployeeProfile.findOne({ user: ctx.id }).select("fullName department").lean();
    senderSeg = seg(profile?.fullName ?? "User").split(" ")[0];
    senderDepartment = profile?.department;
  }
  checkUpload(req.file.originalname, req.file.size, await companyMaxMb());
  await quotaCheck(req.file.size);
  const name = sanitizeName(req.file.originalname);
  const key = `chats/${chatSegment}/${senderSeg}/${randomUUID()}/${name}`;
  let stored;
  try { stored = await getStorage().put(key, req.file.buffer, req.file.mimetype); }
  catch (e) { throw new ApiError(503, "STORAGE_UNAVAILABLE", `Storage provider unavailable: ${e instanceof Error ? e.message : "unknown"}`); }
  const file = await FileRecord.create({
    name, originalName: req.file.originalname, mimeType: req.file.mimetype || "application/octet-stream",
    size: req.file.size, checksum: stored.checksum, storageProvider: getStorage().name, storageKey: stored.key,
    pdfPages: countPdfPages(req.file.buffer, req.file.mimetype || "", req.file.originalname),
    uploadedBy: ctx.id, department: senderDepartment ?? undefined, visibility: "private", version: 1,
  });
  await FileVersion.create({ file: file._id, version: 1, storageProvider: getStorage().name, storageKey: stored.key, size: file.size, mimeType: file.mimeType, checksum: stored.checksum, uploadedBy: ctx.id, note: "Uploaded from chat" });
  await auditFor(req, "file.uploaded", "File", file._id, { name, via: "chat", kind, id });
  return file;
}

const rateMap = new Map<string, { count: number; resetAt: number }>();
function rateCheck(userId: string) {
  const now = Date.now();
  const entry = rateMap.get(userId);
  if (!entry || entry.resetAt < now) { rateMap.set(userId, { count: 1, resetAt: now + 60_000 }); return; }
  entry.count++;
  if (entry.count > 120) throw new ApiError(429, "RATE_LIMITED", "Message rate limit exceeded");
}

async function unreadForConversation(ctx: AuthUserContext, convId: string, member: any) {
  const since = member?.lastReadAt ?? new Date(0);
  return Message.countDocuments({ conversation: convId, sender: { $ne: ctx.id }, deletedAt: null, createdAt: { $gt: since } });
}
async function unreadForChannel(ctx: AuthUserContext, channelId: string, member: any) {
  if (!member) return 0;
  const since = member.lastReadAt ?? new Date(0);
  return Message.countDocuments({ channel: channelId, sender: { $ne: ctx.id }, deletedAt: null, createdAt: { $gt: since } });
}

async function serializeConversation(ctx: AuthUserContext, conv: any) {
  const members = await ConversationMember.find({ conversation: conv._id }).lean();
  const myMember = members.find((m) => String(m.user) === ctx.id);
  const summaries = await userSummaryMap(members.map((m) => String(m.user)));
  const last = conv.lastMessageAt ? await Message.findOne({ conversation: conv._id, deletedAt: null }).sort({ createdAt: -1 }).lean() : null;
  const others = members.filter((m) => String(m.user) !== ctx.id);
  return {
    id: String(conv._id), type: conv.type, name: conv.name ?? "", description: conv.description ?? "", avatarUrl: conv.avatarUrl ?? "",
    members: members.map((m) => ({ user: withSummary(m.user, summaries), joinedAt: m.joinedAt, lastReadAt: m.lastReadAt ?? null })),
    otherUser: conv.type === "dm" && others.length ? withSummary(others[0].user, summaries) : null,
    admins: (conv.admins ?? []).map(String),
    createdBy: String(conv.createdBy),
    unreadCount: await unreadForConversation(ctx, String(conv._id), myMember),
    lastMessage: last ? { body: (last.body ?? "").slice(0, 200), sender: withSummary(last.sender, summaries), createdAt: last.createdAt } : null,
    lastMessageAt: conv.lastMessageAt ?? null, createdAt: conv.createdAt,
  };
}

async function serializeChannel(ctx: AuthUserContext, ch: any) {
  const [memberCount, myMember] = await Promise.all([
    ChannelMember.countDocuments({ channel: ch._id }),
    ChannelMember.findOne({ channel: ch._id, user: ctx.id }).lean(),
  ]);
  return {
    id: String(ch._id), name: ch.name, slug: ch.slug ?? "", description: ch.description ?? "", type: ch.type,
    department: ch.department ? String(ch.department._id ?? ch.department) : null,
    project: ch.project ? String(ch.project._id ?? ch.project) : null,
    moderators: (ch.moderators ?? []).map(String),
    memberCount, isMember: !!myMember, myRole: myMember?.role ?? null,
    unreadCount: await unreadForChannel(ctx, String(ch._id), myMember),
    createdBy: String(ch.createdBy), createdAt: ch.createdAt,
  };
}

async function listMessagesHandler(ctx: AuthUserContext, kind: "conversation" | "channel", id: string, query: any) {
  let member: any = null;
  if (kind === "conversation") member = await requireConversationMember(ctx, id);
  else { const r = await requireChannelAccess(ctx, id); member = r.member; }
  const limit = Math.min(100, Math.max(1, parseInt(String(query.limit ?? "50"), 10) || 50));
  const filter: Record<string, unknown> = { [kind]: id };
  if (query.before && !isNaN(Date.parse(String(query.before)))) filter.createdAt = { $lt: new Date(String(query.before)) };
  if (query.search) filter.body = new RegExp(String(query.search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  if (query.pinned === "true") filter.pinned = true;
  const docs = await Message.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
  // Fetching = delivered to this device (covers recipients who were offline at send time).
  const newlyDelivered = await markMessagesDelivered(docs.map((d: any) => String(d._id)), ctx.id).catch(() => [] as string[]);
  const items = await serializeMessages(docs.reverse());
  if (newlyDelivered.length) {
    const { emitToRoom } = await import("../../lib/realtime.js");
    emitToRoom(`${kind}:${id}`, "message:delivered", { messageIds: newlyDelivered, userId: ctx.id });
  }
  return { items, member, hasMore: docs.length === limit };
}

export const communicationRouter = Router();
communicationRouter.use(authenticate);

// ---------- Conversations ----------
communicationRouter.get("/conversations", asyncHandler(async (req, res) => {
  const memberships = await ConversationMember.find({ user: req.auth!.id }).select("conversation").lean();
  const ids = memberships.map((m) => String(m.conversation));
  const convs = await Conversation.find({ _id: { $in: ids }, deletedAt: null }).sort({ lastMessageAt: -1, createdAt: -1 }).lean();
  ok(res, await Promise.all(convs.map((c) => serializeConversation(req.auth!, c))));
}));

communicationRouter.post("/conversations", requirePermission("messages.send"), asyncHandler(async (req, res) => {
  const data = z.object({
    type: z.enum(["dm", "group"]), userId: z.string().optional(), name: z.string().max(120).optional(),
    description: z.string().max(1000).optional(), participantIds: z.array(z.string()).max(100).optional(),
  }).parse(req.body);
  if (data.type === "dm") {
    if (!data.userId) throw badRequest("userId required for DM");
    const otherId = assertId(data.userId, "user id");
    if (otherId === req.auth!.id) throw badRequest("Cannot DM yourself");
    // Existing 1:1?
    const myConvs = await ConversationMember.find({ user: req.auth!.id }).select("conversation").lean();
    for (const mc of myConvs) {
      const conv = await Conversation.findById(mc.conversation).lean();
      if (!conv || conv.type !== "dm") continue;
      const members = await ConversationMember.find({ conversation: conv._id }).select("user").lean();
      const memberIds = members.map((m) => String(m.user));
      if (memberIds.length === 2 && memberIds.includes(otherId)) {
        return ok(res, { conversation: await serializeConversation(req.auth!, conv) });
      }
    }
    const conv = await Conversation.create({ type: "dm", createdBy: req.auth!.id, admins: [req.auth!.id] });
    await ConversationMember.create([{ conversation: conv._id, user: req.auth!.id }, { conversation: conv._id, user: otherId }]);
    await auditFor(req, "conversation.dm_created", "Conversation", conv._id, { withUser: otherId });
    return ok(res, { conversation: await serializeConversation(req.auth!, conv.toObject()) }, 201);
  }
  if (!hasPermission(req.auth!, "channels.create") && !isAdminLike(req.auth!)) throw forbidden("channels.create required to create groups");
  if (!data.name?.trim()) throw badRequest("Group name required");
  const participants = [...new Set([req.auth!.id, ...(data.participantIds ?? []).filter(validId)])];
  if (participants.length < 2) throw badRequest("Add at least one participant");
  const conv = await Conversation.create({ type: "group", name: data.name.trim(), description: data.description ?? "", createdBy: req.auth!.id, admins: [req.auth!.id] });
  await ConversationMember.create(participants.map((u) => ({ conversation: conv._id, user: u })));
  await auditFor(req, "conversation.group_created", "Conversation", conv._id, { participants: participants.length });
  ok(res, { conversation: await serializeConversation(req.auth!, conv.toObject()) }, 201);
}));

communicationRouter.get("/conversations/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "conversation id");
  await requireConversationMember(req.auth!, id);
  const conv = await Conversation.findById(id).lean();
  if (!conv) throw notFound("Conversation not found");
  ok(res, { conversation: await serializeConversation(req.auth!, conv) });
}));

communicationRouter.patch("/conversations/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "conversation id");
  const conv = await Conversation.findById(id).lean();
  if (!conv) throw notFound("Conversation not found");
  await requireConversationMember(req.auth!, id);
  const isAdmin = (conv.admins ?? []).map(String).includes(req.auth!.id) || String(conv.createdBy) === req.auth!.id || isAdminLike(req.auth!);
  if (!isAdmin) throw forbidden("Only group admins can edit group settings");
  const data = z.object({ name: z.string().min(1).max(120).optional(), description: z.string().max(1000).optional(), avatarUrl: z.string().max(500).optional() }).parse(req.body);
  await Conversation.updateOne({ _id: id }, data);
  ok(res, { conversation: await serializeConversation(req.auth!, await Conversation.findById(id).lean()) });
}));

communicationRouter.post("/conversations/:id/members", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "conversation id");
  const conv = await Conversation.findById(id).lean();
  if (!conv || conv.type !== "group") throw badRequest("Only group conversations have member management");
  const isAdmin = (conv.admins ?? []).map(String).includes(req.auth!.id) || String(conv.createdBy) === req.auth!.id || isAdminLike(req.auth!);
  if (!isAdmin) throw forbidden("Only group admins can add members");
  const { userIds } = z.object({ userIds: z.array(z.string()).min(1).max(100) }).parse(req.body);
  for (const raw of userIds) {
    const uid = assertId(raw, "user id");
    await ConversationMember.updateOne({ conversation: id, user: uid }, { $setOnInsert: { joinedAt: new Date() } }, { upsert: true });
  }
  await auditFor(req, "conversation.members_added", "Conversation", id, { userIds });
  ok(res, { conversation: await serializeConversation(req.auth!, await Conversation.findById(id).lean()) });
}));
communicationRouter.delete("/conversations/:id/members/:userId", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "conversation id");
  const userId = assertId(req.params.userId, "user id");
  const conv = await Conversation.findById(id).lean();
  if (!conv) throw notFound("Conversation not found");
  const isAdmin = (conv.admins ?? []).map(String).includes(req.auth!.id) || String(conv.createdBy) === req.auth!.id || isAdminLike(req.auth!);
  if (!isAdmin && req.auth!.id !== userId) throw forbidden();
  await ConversationMember.deleteOne({ conversation: id, user: userId });
  await auditFor(req, "conversation.member_removed", "Conversation", id, { userId });
  ok(res, { removed: true });
}));

communicationRouter.get("/conversations/:id/messages", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "conversation id");
  const { items, hasMore } = await listMessagesHandler(req.auth!, "conversation", id, req.query);
  ok(res, { items, hasMore });
}));
communicationRouter.post("/conversations/:id/messages", requirePermission("messages.send"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "conversation id");
  rateCheck(req.auth!.id);
  const data = z.object({ body: z.string().max(10000).optional(), replyToId: z.string().optional().nullable(), attachmentIds: z.array(z.string()).max(10).optional(), mentionIds: z.array(z.string()).max(50).optional(), clientId: z.string().max(100).optional() }).parse(req.body);
  const result = await sendMessageCore({ ctx: req.auth!, body: data.body, conversationId: id, replyToId: data.replyToId, attachmentIds: data.attachmentIds, mentionIds: data.mentionIds, clientId: data.clientId });
  const [serialized] = await serializeMessages([result.message]);
  ok(res, { message: serialized, duplicate: result.duplicate }, result.duplicate ? 200 : 201);
}));
communicationRouter.post("/conversations/:id/read", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "conversation id");
  await markConversationRead(req.auth!, id);
  ok(res, { read: true });
}));
communicationRouter.post("/conversations/:id/attachments/upload", requirePermission("files.upload", "messages.send"), chatUploadMiddleware.single("file"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "conversation id");
  const file = await uploadChatDocument(req, "conversation", id);
  ok(res, { file: serializeFile(file.toObject()) }, 201);
}));

// ---------- Channels ----------
communicationRouter.get("/channels", asyncHandler(async (req, res) => {
  const ctx = req.auth!;
  const channels = await Channel.find({ archivedAt: null }).lean();
  const myMemberships = await ChannelMember.find({ user: ctx.id }).select("channel").lean();
  const memberSet = new Set(myMemberships.map((m) => String(m.channel)));
  const visible = channels.filter((ch: any) =>
    isAdminLike(ctx) || memberSet.has(String(ch._id)) ||
    ["public", "general"].includes(ch.type) ||
    (ch.type === "department" && ch.department && oid(ch.department) === ctx.departmentId));
  ok(res, await Promise.all(visible.map((c) => serializeChannel(ctx, c))));
}));

communicationRouter.post("/channels", requirePermission("channels.create"), asyncHandler(async (req, res) => {
  const data = z.object({
    name: z.string().min(1).max(100), description: z.string().max(1000).optional(),
    type: z.enum(["public", "private", "department", "project", "announcement", "general"]).default("public"),
    department: z.string().optional().nullable(), project: z.string().optional().nullable(),
    memberIds: z.array(z.string()).max(200).optional(),
  }).parse(req.body);
  if (data.type === "department") {
    const deptId = data.department ?? req.auth!.departmentId;
    if (!deptId) throw badRequest("Department channel needs a department");
    data.department = deptId;
  }
  if (data.type === "announcement" && !hasPermission(req.auth!, "announcements.manage") && !isAdminLike(req.auth!)) throw forbidden("Announcement channels require announcements.manage");
  let slug = data.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "channel";
  let suffix = 1;
  while (await Channel.findOne({ slug }).lean()) { suffix++; slug = `${slug}-${suffix}`; }
  const channel = await Channel.create({
    name: data.name, slug, description: data.description ?? "", type: data.type,
    department: data.department ?? undefined, project: data.project ?? undefined,
    createdBy: req.auth!.id, moderators: [req.auth!.id],
  });
  const memberIds = [...new Set([req.auth!.id, ...(data.memberIds ?? []).filter(validId)])];
  await ChannelMember.create(memberIds.map((u) => ({ channel: channel._id, user: u, role: u === req.auth!.id ? "moderator" : "member" })));
  await auditFor(req, "channel.created", "Channel", channel._id, { type: data.type });
  ok(res, { channel: await serializeChannel(req.auth!, channel.toObject()) }, 201);
}));

communicationRouter.get("/channels/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "channel id");
  const { channel } = await requireChannelAccess(req.auth!, id);
  const members = await ChannelMember.find({ channel: id }).lean();
  const summaries = await userSummaryMap(members.map((m) => String(m.user)));
  ok(res, {
    channel: await serializeChannel(req.auth!, channel),
    members: members.map((m) => ({ user: withSummary(m.user, summaries), role: m.role, joinedAt: m.joinedAt })),
  });
}));
communicationRouter.patch("/channels/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "channel id");
  const { channel, member } = await requireChannelAccess(req.auth!, id);
  const canManage = isAdminLike(req.auth!) || hasPermission(req.auth!, "channels.manage") || member?.role === "moderator" || String(channel.createdBy) === req.auth!.id;
  if (!canManage) throw forbidden("Only channel moderators can edit this channel");
  const data = z.object({ name: z.string().min(1).max(100).optional(), description: z.string().max(1000).optional(), type: z.enum(["public", "private", "department", "project", "announcement", "general"]).optional(), moderatorIds: z.array(z.string()).max(50).optional() }).parse(req.body);
  const update: Record<string, unknown> = {};
  if (data.name !== undefined) update.name = data.name;
  if (data.description !== undefined) update.description = data.description;
  if (data.type !== undefined) update.type = data.type;
  if (data.moderatorIds !== undefined) update.moderators = data.moderatorIds.filter(validId);
  await Channel.updateOne({ _id: id }, update);
  await auditFor(req, "channel.updated", "Channel", id, {});
  ok(res, { channel: await serializeChannel(req.auth!, await Channel.findById(id).lean()) });
}));
communicationRouter.post("/channels/:id/join", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "channel id");
  const channel = await Channel.findById(id).lean();
  if (!channel) throw notFound("Channel not found");
  const open = ["public", "general"].includes(channel.type) || (channel.type === "department" && channel.department && oid(channel.department) === req.auth!.departmentId);
  if (!open) throw forbidden("Only moderators can add members to this channel");
  await ChannelMember.updateOne({ channel: id, user: req.auth!.id }, { $setOnInsert: { joinedAt: new Date() } }, { upsert: true });
  ok(res, { channel: await serializeChannel(req.auth!, channel) });
}));
communicationRouter.post("/channels/:id/members", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "channel id");
  const { channel, member } = await requireChannelAccess(req.auth!, id);
  const canManage = isAdminLike(req.auth!) || hasPermission(req.auth!, "channels.manage") || member?.role === "moderator" || String(channel.createdBy) === req.auth!.id;
  if (!canManage) throw forbidden("Only moderators can add members");
  const data = z.object({ userId: z.string().optional(), userIds: z.array(z.string()).max(100).optional(), role: z.enum(["moderator", "member"]).default("member") }).parse(req.body);
  const ids = [...(data.userId ? [data.userId] : []), ...(data.userIds ?? [])];
  for (const raw of ids) {
    const uid = assertId(raw, "user id");
    await ChannelMember.updateOne({ channel: id, user: uid }, { role: data.role, $setOnInsert: { joinedAt: new Date() } }, { upsert: true });
    if (data.role === "moderator") await Channel.updateOne({ _id: id }, { $addToSet: { moderators: uid } });
  }
  await auditFor(req, "channel.members_added", "Channel", id, { userIds: ids });
  ok(res, { channel: await serializeChannel(req.auth!, await Channel.findById(id).lean()) });
}));
communicationRouter.delete("/channels/:id/members/:userId", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "channel id");
  const userId = assertId(req.params.userId, "user id");
  const { channel, member } = await requireChannelAccess(req.auth!, id);
  const canManage = isAdminLike(req.auth!) || hasPermission(req.auth!, "channels.manage") || member?.role === "moderator" || String(channel.createdBy) === req.auth!.id;
  if (!canManage && req.auth!.id !== userId) throw forbidden();
  await ChannelMember.deleteOne({ channel: id, user: userId });
  await Channel.updateOne({ _id: id }, { $pull: { moderators: userId } });
  ok(res, { removed: true });
}));
communicationRouter.delete("/channels/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "channel id");
  const channel = await Channel.findById(id).lean();
  if (!channel) throw notFound("Channel not found");
  const isMod = (channel.moderators ?? []).map(String).includes(req.auth!.id) || String(channel.createdBy) === req.auth!.id;
  if (!hasPermission(req.auth!, "channels.manage") && !isAdminLike(req.auth!) && !isMod) throw forbidden();
  await Channel.updateOne({ _id: id }, { archivedAt: new Date() });
  await auditFor(req, "channel.archived", "Channel", id, {});
  ok(res, { archived: true });
}));
communicationRouter.get("/channels/:id/messages", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "channel id");
  const { items, hasMore } = await listMessagesHandler(req.auth!, "channel", id, req.query);
  ok(res, { items, hasMore });
}));
communicationRouter.post("/channels/:id/messages", requirePermission("messages.send"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "channel id");
  rateCheck(req.auth!.id);
  const data = z.object({ body: z.string().max(10000).optional(), replyToId: z.string().optional().nullable(), attachmentIds: z.array(z.string()).max(10).optional(), mentionIds: z.array(z.string()).max(50).optional(), clientId: z.string().max(100).optional() }).parse(req.body);
  const result = await sendMessageCore({ ctx: req.auth!, body: data.body, channelId: id, replyToId: data.replyToId, attachmentIds: data.attachmentIds, mentionIds: data.mentionIds, clientId: data.clientId });
  const [serialized] = await serializeMessages([result.message]);
  ok(res, { message: serialized, duplicate: result.duplicate }, result.duplicate ? 200 : 201);
}));
communicationRouter.post("/channels/:id/read", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "channel id");
  await markChannelRead(req.auth!, id);
  ok(res, { read: true });
}));
communicationRouter.post("/channels/:id/attachments/upload", requirePermission("files.upload", "messages.send"), chatUploadMiddleware.single("file"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "channel id");
  const file = await uploadChatDocument(req, "channel", id);
  ok(res, { file: serializeFile(file.toObject()) }, 201);
}));

// ---------- Message item actions ----------
async function loadMessageForAction(ctx: AuthUserContext, messageId: string) {
  const msg = await Message.findById(messageId).lean();
  if (!msg || msg.deletedAt) throw notFound("Message not found");
  if (msg.conversation) await requireConversationMember(ctx, String(msg.conversation._id ?? msg.conversation));
  else if (msg.channel) await requireChannelAccess(ctx, String(msg.channel._id ?? msg.channel));
  return msg;
}
communicationRouter.patch("/messages/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "message id");
  const msg = await loadMessageForAction(req.auth!, id);
  if (String(msg.sender) !== req.auth!.id) throw forbidden("You can only edit your own messages");
  const settings = await CompanySettings.findOne({ key: "company" }).lean();
  const windowMin = settings?.messageEditWindowMinutes ?? 15;
  if (Date.now() - new Date(msg.createdAt).getTime() > windowMin * 60_000) throw badRequest(`Edit window (${windowMin} minutes) has passed`);
  const { body } = z.object({ body: z.string().min(1).max(10000) }).parse(req.body);
  await Message.updateOne({ _id: id }, { body, editedAt: new Date() });
  const fresh = await Message.findById(id).lean();
  const room = fresh!.conversation ? `conversation:${fresh!.conversation}` : `channel:${fresh!.channel}`;
  const [serialized] = await serializeMessages([fresh]);
  emitToRoom(room, "message:updated", serialized);
  ok(res, { message: serialized });
}));
communicationRouter.delete("/messages/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "message id");
  const msg = await loadMessageForAction(req.auth!, id);
  const own = String(msg.sender) === req.auth!.id;
  let moderator = hasPermission(req.auth!, "messages.moderate") || isAdminLike(req.auth!);
  if (msg.channel) {
    const ch = await Channel.findById(msg.channel).lean();
    if (ch && ((ch.moderators ?? []).map(String).includes(req.auth!.id) || String(ch.createdBy) === req.auth!.id)) moderator = true;
  }
  if (msg.conversation) {
    const conv = await Conversation.findById(msg.conversation).lean();
    if (conv && ((conv.admins ?? []).map(String).includes(req.auth!.id) || String(conv.createdBy) === req.auth!.id)) moderator = true;
  }
  if (!own && !moderator) throw forbidden("You can only delete your own messages (moderators may delete others)");
  await Message.updateOne({ _id: id }, { deletedAt: new Date(), body: "" });
  const room = msg.conversation ? `conversation:${msg.conversation}` : `channel:${msg.channel}`;
  emitToRoom(room, "message:deleted", { id, conversationId: msg.conversation ? String(msg.conversation) : null, channelId: msg.channel ? String(msg.channel) : null });
  await auditFor(req, "message.deleted", "Message", id, { own });
  ok(res, { deleted: true });
}));
communicationRouter.post("/messages/:id/reactions", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "message id");
  const msg = await loadMessageForAction(req.auth!, id);
  const { emoji } = z.object({ emoji: z.string().min(1).max(16) }).parse(req.body);
  const reactions = msg.reactions ?? [];
  const idx = reactions.findIndex((r: any) => String(r.user) === req.auth!.id && r.emoji === emoji);
  if (idx >= 0) reactions.splice(idx, 1); else reactions.push({ user: req.auth!.id as any, emoji });
  await Message.updateOne({ _id: id }, { reactions });
  const fresh = await Message.findById(id).lean();
  const room = fresh!.conversation ? `conversation:${fresh!.conversation}` : `channel:${fresh!.channel}`;
  const [serialized] = await serializeMessages([fresh]);
  emitToRoom(room, "message:updated", serialized);
  ok(res, { message: serialized });
}));
communicationRouter.post("/messages/:id/pin", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "message id");
  const msg = await loadMessageForAction(req.auth!, id);
  const next = !msg.pinned;
  await Message.updateOne({ _id: id }, { pinned: next });
  await auditFor(req, next ? "message.pinned" : "message.unpinned", "Message", id, {});
  ok(res, { pinned: next });
}));
// Silence unused import warnings in bundled typecheck (Department used via channel filters in list scope)
void Department;
