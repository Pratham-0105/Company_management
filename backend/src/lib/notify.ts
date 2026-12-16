import { Notification } from "../models/System.js";
import { User } from "../models/User.js";
import { emitToUser } from "./realtime.js";

interface NotifyOpts {
  type: string; title: string; body?: string; actor?: string | null;
  entityType?: string; entityId?: string | unknown;
  prefKey?: "taskAssigned" | "mentions" | "messages" | "files" | "announcements" | "meetings";
}
export async function notify(userId: string, opts: NotifyOpts) {
  if (opts.actor && String(opts.actor) === String(userId)) return null;
  const user = await User.findById(userId).select("notificationPrefs status").lean();
  if (!user || user.status !== "active") return null;
  const prefs = (user.notificationPrefs ?? {}) as Record<string, boolean>;
  if (prefs.inApp === false) return null;
  if (opts.prefKey && prefs[opts.prefKey] === false) return null;
  const doc = await Notification.create({
    user: userId, type: opts.type, title: opts.title, body: opts.body ?? "",
    actor: opts.actor ?? undefined, entityType: opts.entityType ?? "", entityId: opts.entityId ? String(opts.entityId) : "",
  });
  emitToUser(String(userId), "notification:new", serializeNotification(doc));
  return doc;
}
export async function notifyMany(userIds: (string | { toString(): string })[], opts: NotifyOpts) {
  const uniq = [...new Set(userIds.map(String))];
  await Promise.allSettled(uniq.map((id) => notify(id, opts)));
}
export function serializeNotification(n: any) {
  return { id: String(n._id), type: n.type, title: n.title, body: n.body ?? "", actor: n.actor ? String(n.actor) : null, entityType: n.entityType ?? "", entityId: n.entityId ?? "", readAt: n.readAt ?? null, createdAt: n.createdAt };
}
