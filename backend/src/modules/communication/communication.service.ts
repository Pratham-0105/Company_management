import { Channel, ChannelMember, Conversation, ConversationMember, Message } from "../../models/Communication.js";
import { FilePermission, FileRecord } from "../../models/Storage.js";
import { loadAuthContext } from "../../lib/context.js";
import { forbidden, notFound } from "../../lib/errors.js";
import { notifyMany } from "../../lib/notify.js";
import { emitToRoom, getIo } from "../../lib/realtime.js";
import { userSummaryMap, withSummary } from "../../lib/userSummary.js";
import { canAccessFile } from "../files/files.service.js";
import type { AuthUserContext } from "../../lib/permissions.js";
import { isAdminLike } from "../../lib/permissions.js";

export const oid = (v: unknown) => (v ? String((v as any)._id ?? v) : "");

export async function requireConversationMember(ctx: AuthUserContext, conversationId: string) {
  const member = await ConversationMember.findOne({ conversation: conversationId, user: ctx.id }).lean();
  if (!member) throw forbidden("You are not a member of this conversation");
  return member;
}
export async function requireChannelAccess(ctx: AuthUserContext, channelId: string) {
  const channel = await Channel.findById(channelId).lean();
  if (!channel || channel.archivedAt) throw notFound("Channel not found");
  if (isAdminLike(ctx)) return { channel, member: null };
  const member = await ChannelMember.findOne({ channel: channelId, user: ctx.id }).lean();
  if (member) return { channel, member };
  if (channel.type === "public" || channel.type === "general") return { channel, member: null };
  if (channel.type === "department" && channel.department && oid(channel.department) === ctx.departmentId) return { channel, member: null };
  throw forbidden("You are not a member of this channel");
}
export async function isChannelMember(channelId: string, userId: string) {
  return !!(await ChannelMember.findOne({ channel: channelId, user: userId }).lean());
}

export function serializeMessage(m: any, summaries: Map<string, any>) {
  return {
    id: String(m._id), conversation: m.conversation ? String(m.conversation._id ?? m.conversation) : null,
    channel: m.channel ? String(m.channel._id ?? m.channel) : null,
    sender: withSummary(m.sender, summaries), body: m.deletedAt ? "" : (m.body ?? ""),
    attachments: (m.attachments ?? []).map((a: any) => String(a._id ?? a)),
    replyTo: m.replyTo ? String(m.replyTo._id ?? m.replyTo) : null,
    mentions: (m.mentions ?? []).map((x: any) => String(x._id ?? x)),
    deliveredTo: (m.deliveredTo ?? []).map((r: any) => String(r.user?._id ?? r.user)),
    reactions: (m.reactions ?? []).map((r: any) => ({ user: String(r.user?._id ?? r.user), emoji: r.emoji })),
    pinned: !!m.pinned, editedAt: m.editedAt ?? null, deleted: !!m.deletedAt, createdAt: m.createdAt,
  };
}

/** Mark messages as delivered to a user (idempotent). Returns ids newly marked. */
export async function markMessagesDelivered(messageIds: string[], userId: string): Promise<string[]> {
  if (!messageIds.length) return [];
  const docs = await Message.find({ _id: { $in: messageIds } }).select("deliveredTo").lean();
  const missing = docs.filter((d: any) => !(d.deliveredTo ?? []).some((r: any) => oid(r.user) === userId)).map((d: any) => String(d._id));
  if (missing.length) {
    await Message.bulkWrite(missing.map((_id) => ({
      updateOne: { filter: { _id }, update: { $push: { deliveredTo: { user: userId, at: new Date() } } } },
    })) as any);
  }
  return missing;
}
export async function markDeliveredForRoom(kind: "conversation" | "channel", roomId: string, userId: string): Promise<string[]> {
  const filter = kind === "conversation" ? { conversation: roomId, sender: { $ne: userId } } : { channel: roomId, sender: { $ne: userId } };
  const docs = await Message.find(filter).select("_id").lean();
  return markMessagesDelivered(docs.map((d: any) => String(d._id)), userId);
}

export async function serializeMessages(docs: any[]) {
  const ids = docs.flatMap((m) => [oid(m.sender), ...(m.mentions ?? []).map(oid), ...(m.reactions ?? []).map((r: any) => oid(r.user))]);
  const summaries = await userSummaryMap(ids);
  return docs.map((m) => serializeMessage(m, summaries));
}

interface SendInput {
  ctx: AuthUserContext; body?: string; conversationId?: string; channelId?: string;
  replyToId?: string | null; attachmentIds?: string[]; mentionIds?: string[]; clientId?: string;
}

/** Persist + broadcast a message. Used by both REST and Socket.IO. Idempotent on clientId. */
export async function sendMessageCore(input: SendInput) {
  const { ctx } = input;
  const body = (input.body ?? "").trim();
  const attachmentIds = input.attachmentIds ?? [];
  if (!body && !attachmentIds.length) throw forbidden("Message body or attachment required");
  if (body.length > 10000) throw forbidden("Message too long");

  let room: string;
  if (input.conversationId) {
    await requireConversationMember(ctx, input.conversationId);
    room = `conversation:${input.conversationId}`;
  } else if (input.channelId) {
    const { channel, member } = await requireChannelAccess(ctx, input.channelId);
    if (channel.type === "announcement" && !member && !isAdminLike(ctx)) throw forbidden("Only channel moderators may post announcements");
    if ((channel.type === "private") && !member && !isAdminLike(ctx)) throw forbidden("You are not a member of this channel");
    room = `channel:${input.channelId}`;
  } else throw forbidden("conversationId or channelId required");

  if (input.clientId) {
    const existing = await Message.findOne({ sender: ctx.id, clientId: input.clientId }).lean();
    if (existing) return { message: existing, room, duplicate: true };
  }

  // Verify attachment access.
  const validAttachments: string[] = [];
  for (const fid of attachmentIds) {
    const f = await FileRecord.findById(fid).lean();
    if (!f || f.deletedAt) throw notFound("Attachment not found");
    if (!(await canAccessFile(ctx, f, "view"))) throw forbidden("No access to attached file");
    validAttachments.push(String(f._id));
  }

  // Sharing from chat: attaching a document shares it with the other participants
  // (download grant) so recipients can open it even when the file is private to the sender.
  if (validAttachments.length) {
    try {
      const recipientIds: string[] = input.conversationId
        ? (await ConversationMember.find({ conversation: input.conversationId, user: { $ne: ctx.id } }).select("user").lean()).map((m) => String(m.user))
        : input.channelId
          ? (await ChannelMember.find({ channel: input.channelId, user: { $ne: ctx.id } }).select("user").lean()).map((m) => String(m.user))
          : [];
      for (const fid of validAttachments) {
        const f = await FileRecord.findById(fid).lean();
        if (!f) continue;
        for (const uid of recipientIds) {
          const rctx = await loadAuthContext(uid);
          if (!rctx) continue;
          if (await canAccessFile(rctx, f, "download")) continue;
          const existingGrant = await FilePermission.findOne({
            targetType: "file", target: fid, granteeType: "user", grantee: uid,
            access: { $in: ["download", "edit", "delete"] },
            $and: [{ $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] }],
          }).lean();
          if (!existingGrant) {
            await FilePermission.create({ targetType: "file", target: fid, granteeType: "user", grantee: uid, access: "download", grantedBy: ctx.id });
          }
        }
      }
    } catch (e) { console.error("[share] chat attachment grants failed:", e); }
  }

  const msg = await Message.create({
    conversation: input.conversationId ?? undefined, channel: input.channelId ?? undefined,
    sender: ctx.id, body, replyTo: input.replyToId ?? undefined, clientId: input.clientId ?? undefined,
    attachments: validAttachments, mentions: input.mentionIds ?? [],
  });

  if (input.conversationId) await Conversation.findByIdAndUpdate(input.conversationId, { lastMessageAt: msg.createdAt });
  const [serialized] = await serializeMessages([msg.toObject()]);
  emitToRoom(room, "message:new", serialized);

  // Delivery receipts (WhatsApp-style ticks): ask each online recipient's client to ack
  // receipt over their user room; an ack means delivered to their device. Fire-and-forget
  // so the sender's response never waits on recipients. Offline recipients get marked
  // delivered later when they fetch/join (REST list + socket join paths).
  void (async () => {
    try {
      const io = getIo();
      if (!io) return;
      let recipientIds: string[] = [];
      if (input.conversationId) {
        const members = await ConversationMember.find({ conversation: input.conversationId, user: { $ne: ctx.id } }).select("user").lean();
        recipientIds = members.map((m) => String(m.user));
      } else if (input.channelId) {
        const members = await ChannelMember.find({ channel: input.channelId, user: { $ne: ctx.id } }).select("user").lean();
        recipientIds = members.map((m) => String(m.user));
      }
      await Promise.allSettled(recipientIds.map(async (uid) => {
        try {
          await io.to(`user:${uid}`).timeout(2500).emitWithAck("message:new", serialized);
          const newly = await markMessagesDelivered([String(msg._id)], uid);
          if (newly.length) emitToRoom(room, "message:delivered", { messageId: String(msg._id), userId: uid });
        } catch { /* offline or no ack within timeout — fetch/join marking covers it */ }
      }));
    } catch { /* delivery tracking must never break sending */ }
  })();

  // Notifications: mentions + other members (DMs/groups), channel mentions only.
  try {
    if (input.conversationId) {
      const members = await ConversationMember.find({ conversation: input.conversationId, user: { $ne: ctx.id } }).select("user").lean();
      const mentionSet = new Set((input.mentionIds ?? []).map(String));
      await notifyMany(members.map((m) => String(m.user)), {
        type: "message", title: mentionSet.size ? "You were mentioned" : "New message", body: body.slice(0, 160),
        actor: ctx.id, entityType: "conversation", entityId: input.conversationId, prefKey: "messages",
      });
    } else if (input.channelId && (input.mentionIds ?? []).length) {
      await notifyMany(input.mentionIds!, {
        type: "mention", title: "Channel mention", body: body.slice(0, 160),
        actor: ctx.id, entityType: "channel", entityId: input.channelId, prefKey: "mentions",
      });
    }
  } catch (e) { console.error("[notify] message", e); }

  return { message: msg.toObject(), room, duplicate: false };
}

export async function markConversationRead(ctx: AuthUserContext, conversationId: string) {
  await requireConversationMember(ctx, conversationId);
  await ConversationMember.updateOne({ conversation: conversationId, user: ctx.id }, { lastReadAt: new Date() });
  emitToRoom(`conversation:${conversationId}`, "message:read", { conversationId, userId: ctx.id, at: new Date().toISOString() });
}
export async function markChannelRead(ctx: AuthUserContext, channelId: string) {
  await requireChannelAccess(ctx, channelId);
  await ChannelMember.updateOne({ channel: channelId, user: ctx.id }, { lastReadAt: new Date() });
  emitToRoom(`channel:${channelId}`, "message:read", { channelId, userId: ctx.id, at: new Date().toISOString() });
}
