import { Router } from "express";
import { accessibleProjectIds, visibleTaskFilter } from "../../lib/access.js";
import { asyncHandler, ok } from "../../lib/errors.js";
import { hasPermission, isAdminLike } from "../../lib/permissions.js";
import { userSummaryMap, withSummary } from "../../lib/userSummary.js";
import { authenticate } from "../../middleware/auth.js";
import { AuditLog, CompanySettings, Notification } from "../../models/System.js";
import { Project } from "../../models/Work.js";
import { ConversationMember, Message } from "../../models/Communication.js";
import { FileRecord } from "../../models/Storage.js";
import { Task } from "../../models/Work.js";
import { User, Invitation, EmployeeProfile } from "../../models/User.js";
import { serializeTask } from "../tasks/tasks.routes.js";
import { Meeting } from "../../models/Meeting.js";
import { serializeMeetings, visibleMeetingFilter } from "../meetings/meetings.service.js";
import { serializeFile } from "../files/files.routes.js";
import { canAccessFile } from "../files/files.service.js";
import { Department } from "../../models/Organization.js";

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);

export const dashboardRouter = Router();
dashboardRouter.use(authenticate);

dashboardRouter.get("/summary", asyncHandler(async (req, res) => {
  const ctx = req.auth!;
  const now = new Date();
  const todayStart = startOfDay(now), todayEnd = endOfDay(now);
  const weekAgo = new Date(now.getTime() - 7 * 86400_000);
  const visible = await visibleTaskFilter(ctx);

  const [myOpen, dueToday, overdue, completedWeek, activeProjectsCount] = await Promise.all([
    Task.countDocuments({ assignees: ctx.id, status: { $nin: ["completed", "cancelled"] }, deletedAt: null }),
    Task.countDocuments({ assignees: ctx.id, dueDate: { $gte: todayStart, $lte: todayEnd }, status: { $nin: ["completed", "cancelled"] }, deletedAt: null }),
    Task.countDocuments({ assignees: ctx.id, dueDate: { $lt: now }, status: { $nin: ["completed", "cancelled"] }, deletedAt: null }),
    Task.countDocuments({ assignees: ctx.id, status: "completed", completedAt: { $gte: weekAgo }, deletedAt: null }),
    (async () => {
      const ids = await accessibleProjectIds(ctx);
      const filter: Record<string, unknown> = { status: "active", archivedAt: null };
      if (ids !== null) filter.$or = [{ _id: { $in: ids } }, { visibility: "company" }];
      return Project.countDocuments(filter);
    })(),
  ]);

  const upcoming = await Task.find({ assignees: ctx.id, dueDate: { $gte: now, $lte: new Date(now.getTime() + 7 * 86400_000) }, status: { $nin: ["completed", "cancelled"] }, deletedAt: null }).sort({ dueDate: 1 }).limit(8).lean();

  // Recent conversations with unread
  const memberships = await ConversationMember.find({ user: ctx.id }).lean();
  const convIds = memberships.map((m) => String(m.conversation));
  const { Conversation } = await import("../../models/Communication.js");
  const convs = await Conversation.find({ _id: { $in: convIds }, deletedAt: null }).sort({ lastMessageAt: -1 }).limit(6).lean();
  const recentConversations = [];
  for (const c of convs) {
    const members = await ConversationMember.find({ conversation: c._id }).lean();
    const summaries = await userSummaryMap(members.map((m) => String(m.user)));
    const my = members.find((m) => String(m.user) === ctx.id);
    const unread = await Message.countDocuments({ conversation: c._id, sender: { $ne: ctx.id }, deletedAt: null, createdAt: { $gt: my?.lastReadAt ?? new Date(0) } });
    const last = c.lastMessageAt ? await Message.findOne({ conversation: c._id, deletedAt: null }).sort({ createdAt: -1 }).lean() : null;
    const other = members.find((m) => String(m.user) !== ctx.id);
    recentConversations.push({
      id: String(c._id), type: c.type, name: c.name ?? (other ? withSummary(other.user, summaries)?.fullName ?? "" : ""),
      otherUser: other ? withSummary(other.user, summaries) : null,
      unreadCount: unread,
      lastMessage: last ? { body: (last.body ?? "").slice(0, 120), createdAt: last.createdAt } : null,
    });
  }

  const recentFilesRaw = await FileRecord.find({ deletedAt: null }).sort({ createdAt: -1 }).limit(30).lean();
  const recentFiles = [];
  for (const f of recentFilesRaw) {
    if (recentFiles.length >= 6) break;
    if (await canAccessFile(ctx, f)) recentFiles.push(f);
  }
  const populatedRecent = await Promise.all(recentFiles.map((f) => FileRecord.findById(f._id).populate("uploadedBy", "email").populate("folder", "name").lean()));
  const fileSummaries = await userSummaryMap(populatedRecent.map((f: any) => f?.uploadedBy && String(f.uploadedBy._id ?? f.uploadedBy)));

  const notifications = await Notification.find({ user: ctx.id }).sort({ createdAt: -1 }).limit(6).lean();
  const unreadNotifications = await Notification.countDocuments({ user: ctx.id, readAt: null });

  const auditFilter = hasPermission(ctx, "audit.view") ? {} : { actor: ctx.id };
  const recentActivityRaw = await AuditLog.find(auditFilter).sort({ createdAt: -1 }).limit(8).lean();
  const actSummaries = await userSummaryMap(recentActivityRaw.map((a) => a.actor && String(a.actor)));

  const isAdminView = hasPermission(ctx, "users.view") || isAdminLike(ctx);
  let admin: Record<string, unknown> | null = null;
  if (isAdminView) {
    const [totalEmployees, activeEmployees, invitedCount, deptRows, storageAgg] = await Promise.all([
      User.countDocuments({}),
      User.countDocuments({ status: "active" }),
      Invitation.countDocuments({ status: "pending", expiresAt: { $gt: now } }),
      Department.find({ archivedAt: null }).select("name code").lean(),
      FileRecord.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: null, total: { $sum: "$size" } } }]),
    ]);
    const deptCounts = await EmployeeProfile.aggregate([{ $group: { _id: "$department", count: { $sum: 1 } } }]);
    const cmap = new Map(deptCounts.map((c: any) => [String(c._id), c.count]));
    const settings = await CompanySettings.findOne({ key: "company" }).lean();
    admin = {
      totalEmployees, activeEmployees, pendingInvitations: invitedCount,
      departments: deptRows.map((d: any) => ({ id: String(d._id), name: d.name, employees: cmap.get(String(d._id)) ?? 0 })),
      storageUsedBytes: storageAgg[0]?.total ?? 0,
      storageQuotaBytes: settings?.storageQuotaBytes ?? 0,
      overdueAll: await Task.countDocuments({ $and: [visible, { dueDate: { $lt: now }, status: { $nin: ["completed", "cancelled"] } }] }),
      activeProjects: await Project.countDocuments({ status: "active", archivedAt: null }),
    };
  }

  ok(res, {
    myTasks: { open: myOpen, dueToday, overdue, completedThisWeek: completedWeek },
    activeProjects: activeProjectsCount,
    upcomingDeadlines: await serializeTaskList(upcoming),
    upcomingMeetings: await serializeMeetings(await Meeting.find({
      $and: [visibleMeetingFilter(ctx), { status: "scheduled", startAt: { $gte: now } }],
    }).sort({ startAt: 1 }).limit(5).lean()),
    recentConversations,
    recentFiles: populatedRecent.map((f: any) => serializeFile({ ...f, uploadedBy: f.uploadedBy ? { _id: f.uploadedBy._id ?? f.uploadedBy, fullName: f.uploadedBy.email ? fileSummaries.get(String(f.uploadedBy._id ?? f.uploadedBy))?.fullName ?? "" : "", email: f.uploadedBy.email } : null })),
    notifications: notifications.map((n) => ({ id: String(n._id), type: n.type, title: n.title, body: n.body, entityType: n.entityType, entityId: n.entityId, readAt: n.readAt ?? null, createdAt: n.createdAt })),
    unreadNotifications,
    recentActivity: recentActivityRaw.map((a) => ({ id: String(a._id), action: a.action, actor: a.actor ? withSummary(a.actor, actSummaries) : null, entityType: a.entityType, createdAt: a.createdAt })),
    admin,
    visibleTaskTotal: await Task.countDocuments(visible),
  });
}));

async function serializeTaskList(list: any[]) {
  const out = [];
  for (const t of list) out.push(await serializeTask(t));
  return out;
}
