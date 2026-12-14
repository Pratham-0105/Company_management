import { Router } from "express";
import { auditFor } from "../../lib/audit.js";
import { asyncHandler, notFound, ok, paginated, pageParams } from "../../lib/errors.js";
import { serializeNotification } from "../../lib/notify.js";
import { authenticate } from "../../middleware/auth.js";
import { assertId } from "../../middleware/sanitize.js";
import { Notification } from "../../models/System.js";

export const notificationsRouter = Router();
notificationsRouter.use(authenticate);

notificationsRouter.get("/", asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req);
  const filter: Record<string, unknown> = { user: req.auth!.id };
  if (req.query.unreadOnly === "true") filter.readAt = null;
  const [total, docs, unread] = await Promise.all([
    Notification.countDocuments(filter),
    Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Notification.countDocuments({ user: req.auth!.id, readAt: null }),
  ]);
  const data = docs.map(serializeNotification);
  // include unread total alongside pagination payload shape used by frontend helper
  res.json({ success: true, data: { items: data, unreadCount: unread, pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } } });
}));
notificationsRouter.get("/unread-count", asyncHandler(async (req, res) => {
  ok(res, { count: await Notification.countDocuments({ user: req.auth!.id, readAt: null }) });
}));
notificationsRouter.patch("/:id/read", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "notification id");
  const doc = await Notification.findOneAndUpdate({ _id: id, user: req.auth!.id }, { readAt: new Date() }, { new: true }).lean();
  if (!doc) throw notFound("Notification not found");
  ok(res, { notification: serializeNotification(doc) });
}));
notificationsRouter.post("/read-all", asyncHandler(async (req, res) => {
  const r = await Notification.updateMany({ user: req.auth!.id, readAt: null }, { readAt: new Date() });
  ok(res, { updated: r.modifiedCount });
}));
notificationsRouter.delete("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "notification id");
  const doc = await Notification.findOneAndDelete({ _id: id, user: req.auth!.id }).lean();
  if (!doc) throw notFound("Notification not found");
  ok(res, { deleted: true });
}));
void auditFor;
