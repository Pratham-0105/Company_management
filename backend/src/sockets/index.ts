import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { verifyAccessToken } from "../lib/auth.js";
import { loadAuthContext } from "../lib/context.js";
import { setIo, emitToRoom } from "../lib/realtime.js";
import { ChannelMember, ConversationMember } from "../models/Communication.js";
import { Session } from "../models/User.js";
import { markChannelRead, markConversationRead, markDeliveredForRoom, sendMessageCore } from "../modules/communication/communication.service.js";

const onlineUsers = new Map<string, number>(); // userId -> socket count

export function initSockets(httpServer: HttpServer) {
  const io = new Server(httpServer, {
    cors: { origin: [...new Set([...(process.env.FRONTEND_URL ?? "http://localhost:5173").split(",").map((s) => s.trim()).filter(Boolean), "http://localhost:5173", "http://localhost:4173", "https://tauri.localhost", "tauri://localhost"])], credentials: true },
    transports: ["websocket", "polling"],
  });
  setIo(io);

  io.use(async (socket, next) => {
    try {
      let token: string | undefined = (socket.handshake.auth?.token as string) || undefined;
      if (!token) {
        const cookie = socket.handshake.headers.cookie ?? "";
        token = cookie.split(";").map((s) => s.trim()).find((s) => s.startsWith("cw_access="))?.slice("cw_access=".length);
      }
      if (!token) return next(new Error("unauthorized"));
      const payload = verifyAccessToken(token);
      const session = await Session.findById(payload.sid).lean();
      if (!session || session.revokedAt || session.expiresAt < new Date()) return next(new Error("unauthorized"));
      const ctx = await loadAuthContext(payload.sub);
      if (!ctx || ctx.status !== "active") return next(new Error("unauthorized"));
      socket.data.auth = ctx;
      next();
    } catch {
      next(new Error("unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const ctx = socket.data.auth;
    socket.join(`user:${ctx.id}`);
    const prev = onlineUsers.get(ctx.id) ?? 0;
    onlineUsers.set(ctx.id, prev + 1);
    if (prev === 0) socket.broadcast.emit("user:online", { userId: ctx.id });

    socket.on("conversation:join", async (conversationId: string, ack?: (r: unknown) => void) => {
      try {
        const member = await ConversationMember.findOne({ conversation: conversationId, user: ctx.id }).lean();
        if (!member) return ack?.({ error: "forbidden" });
        socket.join(`conversation:${conversationId}`);
        const delivered = await markDeliveredForRoom("conversation", conversationId, ctx.id).catch(() => [] as string[]);
        if (delivered.length) emitToRoom(`conversation:${conversationId}`, "message:delivered", { messageIds: delivered, userId: ctx.id });
        ack?.({ ok: true });
      } catch { ack?.({ error: "failed" }); }
    });
    socket.on("channel:join", async (channelId: string, ack?: (r: unknown) => void) => {
      try {
        const member = await ChannelMember.findOne({ channel: channelId, user: ctx.id }).lean();
        const { Channel } = await import("../models/Communication.js");
        const ch = await Channel.findById(channelId).lean();
        const open = ch && ["public", "general"].includes(ch.type);
        if (!member && !open) return ack?.({ error: "forbidden" });
        socket.join(`channel:${channelId}`);
        const delivered = await markDeliveredForRoom("channel", channelId, ctx.id).catch(() => [] as string[]);
        if (delivered.length) emitToRoom(`channel:${channelId}`, "message:delivered", { messageIds: delivered, userId: ctx.id });
        ack?.({ ok: true });
      } catch { ack?.({ error: "failed" }); }
    });

    socket.on("typing:start", (data: { conversationId?: string; channelId?: string }) => {
      const room = data.conversationId ? `conversation:${data.conversationId}` : data.channelId ? `channel:${data.channelId}` : null;
      if (room) socket.to(room).emit("typing:start", { userId: ctx.id, ...data });
    });
    socket.on("typing:stop", (data: { conversationId?: string; channelId?: string }) => {
      const room = data.conversationId ? `conversation:${data.conversationId}` : data.channelId ? `channel:${data.channelId}` : null;
      if (room) socket.to(room).emit("typing:stop", { userId: ctx.id, ...data });
    });

    socket.on("message:send", async (data: any, ack?: (r: unknown) => void) => {
      try {
        const result = await sendMessageCore({
          ctx, body: data.body, conversationId: data.conversationId, channelId: data.channelId,
          replyToId: data.replyToId, attachmentIds: data.attachmentIds, mentionIds: data.mentionIds, clientId: data.clientId,
        });
        ack?.({ ok: true, messageId: String(result.message._id), duplicate: result.duplicate });
      } catch (e) {
        ack?.({ ok: false, error: e instanceof Error ? e.message : "send failed" });
      }
    });

    socket.on("message:read", async (data: { conversationId?: string; channelId?: string }) => {
      try {
        if (data.conversationId) await markConversationRead(ctx, data.conversationId);
        if (data.channelId) await markChannelRead(ctx, data.channelId);
      } catch { /* ignore */ }
    });

    socket.on("disconnect", () => {
      const n = (onlineUsers.get(ctx.id) ?? 1) - 1;
      if (n <= 0) { onlineUsers.delete(ctx.id); emitToRoom("__none__", "user:offline", { userId: ctx.id }); io.emit("user:offline", { userId: ctx.id }); }
      else onlineUsers.set(ctx.id, n);
    });
  });

  return io;
}
export const isOnline = (userId: string) => onlineUsers.has(userId);
export const onlineUserIds = () => [...onlineUsers.keys()];
