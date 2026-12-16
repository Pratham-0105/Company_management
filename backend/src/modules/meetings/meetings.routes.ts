import { Router } from "express";
import { z } from "zod";
import { auditFor } from "../../lib/audit.js";
import { accessibleProjectIds, escapeRegex, visibleTaskFilter } from "../../lib/access.js";
import { badRequest, forbidden, notFound, ok, paginated, pageParams, asyncHandler } from "../../lib/errors.js";
import { hasPermission, isAdminLike, type AuthUserContext } from "../../lib/permissions.js";
import { authenticate, requirePermission } from "../../middleware/auth.js";
import { assertId, validId } from "../../middleware/sanitize.js";
import { Meeting, MEETING_TYPES, RSVP_STATUSES } from "../../models/Meeting.js";
import { Milestone, Project, Task } from "../../models/Work.js";
import { User } from "../../models/User.js";
import { createProviderMeeting, updateProviderMeeting, deleteProviderMeeting } from "../../services/meetingProviders.js";
import { serializeMeeting, serializeMeetings, visibleMeetingFilter, notifyMeetingParticipants, oid, runMeetingReminders, resolveOrganizerAccessToken } from "./meetings.service.js";
import { serializeTasks } from "../tasks/tasks.routes.js";

const meetingBase = z.object({
  title: z.string().min(1).max(300),
  description: z.string().max(5000).optional(),
  startAt: z.string().datetime(),
  endAt: z.string().datetime(),
  timezone: z.string().max(60).optional(),
  meetingType: z.enum(MEETING_TYPES),
  meetingLink: z.string().url().max(500).optional(),
  participantIds: z.array(z.string()).max(200).optional(),
  location: z.string().max(300).optional(),
  project: z.string().optional().nullable(),
});
const meetingSchema = meetingBase.refine((v) => new Date(v.endAt) > new Date(v.startAt), { message: "End time must be after start time", path: ["endAt"] });
const meetingPatchSchema = meetingBase.partial();

async function requireVisible(ctx: AuthUserContext, meeting: any) {
  if (isAdminLike(ctx) || oid(meeting.organizer) === ctx.id || (meeting.participants ?? []).some((p: any) => oid(p.user) === ctx.id)) return;
  throw forbidden("Meeting not accessible");
}
function canManage(ctx: AuthUserContext, meeting: any): boolean {
  return isAdminLike(ctx) || oid(meeting.organizer) === ctx.id || hasPermission(ctx, "meetings.update") && oid(meeting.organizer) === ctx.id;
}
export function validateManualLink(link: string, type: string): { providerMeetingId: string } {
  let url: URL;
  try { url = new URL(link); } catch { throw badRequest("Meeting link is not a valid URL"); }
  const host = url.hostname.toLowerCase();
  if (type === "zoom") {
    if (!(host === "zoom.us" || host.endsWith(".zoom.us"))) throw badRequest("Paste a Zoom link (zoom.us/…)");
    const m = url.pathname.match(/\/j\/(\d{9,11})/);
    return { providerMeetingId: m?.[1] ?? "" };
  }
  if (!(host === "meet.google.com")) throw badRequest("Paste a Google Meet link (meet.google.com/…)");
  return { providerMeetingId: "" };
}

async function cleanParticipants(ids: string[] | undefined, organizerId: string): Promise<string[]> {
  const uniq = [...new Set((ids ?? []).filter(validId))].filter((id) => id !== organizerId);
  if (uniq.length) {
    const found = await User.find({ _id: { $in: uniq } }).select("_id").lean();
    if (found.length !== uniq.length) throw badRequest("One or more participants were not found");
  }
  return uniq;
}
async function attendeeEmails(participantIds: string[]): Promise<string[]> {
  if (!participantIds.length) return [];
  const users = await User.find({ _id: { $in: participantIds } }).select("email").lean();
  return users.map((u: any) => u.email);
}

export const meetingsRouter = Router();
meetingsRouter.use(authenticate);

meetingsRouter.get("/", requirePermission("meetings.view"), asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req);
  const visible = visibleMeetingFilter(req.auth!);
  const conditions: Record<string, unknown>[] = [visible];
  const and: Record<string, unknown> = {};
  if (req.query.status) and.status = req.query.status;
  else if (req.query.scope !== "all") and.status = "scheduled";
  if (req.query.from) and.startAt = { ...(and.startAt as object ?? {}), $gte: new Date(String(req.query.from)) };
  if (req.query.to) and.startAt = { ...(and.startAt as object ?? {}), $lte: new Date(String(req.query.to)) };
  if (req.query.scope === "upcoming" || !req.query.from) and.startAt = { ...(and.startAt as object ?? {}), $gte: new Date() };
  if (req.query.search) and.title = new RegExp(escapeRegex(String(req.query.search)), "i");
  if (req.query.project) and.project = assertId(req.query.project, "project id");
  if (Object.keys(and).length) conditions.push(and);
  const filter = { $and: conditions };
  const [total, docs] = await Promise.all([
    Meeting.countDocuments(filter),
    Meeting.find(filter).sort({ startAt: 1 }).skip(skip).limit(limit).lean(),
  ]);
  paginated(res, await serializeMeetings(docs), total, page, limit);
}));

meetingsRouter.post("/", requirePermission("meetings.create"), asyncHandler(async (req, res) => {
  const data = meetingSchema.parse(req.body);
  const participantIds = await cleanParticipants(data.participantIds, req.auth!.id);
  if (data.project) {
    const { canViewProject } = await import("../../lib/access.js");
    const project = await Project.findById(assertId(data.project, "project id")).lean();
    if (!project) throw notFound("Project not found");
    if (!(await canViewProject(req.auth!, project))) throw forbidden("No access to that project");
  }
  const startAt = new Date(data.startAt);
  const endAt = new Date(data.endAt);
  const emails = await attendeeEmails(participantIds);
  const organizerToken = await resolveOrganizerAccessToken(req.auth!.id, data.meetingType === "zoom" ? "zoom" : "google");
  const provider = data.meetingLink
    ? { link: data.meetingLink, providerMeetingId: validateManualLink(data.meetingLink, data.meetingType).providerMeetingId, placeholder: false }
    : await createProviderMeeting(data.meetingType, {
        title: data.title, description: data.description, startAt, endAt, timezone: data.timezone, attendeeEmails: emails,
      }, organizerToken);
  const meeting = await Meeting.create({
    title: data.title, description: data.description ?? "", organizer: req.auth!.id,
    participants: participantIds.map((user) => ({ user, responseStatus: "invited" })),
    startAt, endAt, timezone: data.timezone ?? "Asia/Kolkata",
    meetingType: data.meetingType, meetingLink: provider.link, providerMeetingId: provider.providerMeetingId,
    linkIsPlaceholder: provider.placeholder, location: data.location ?? "", project: data.project ?? undefined,
    status: "scheduled",
  });
  await auditFor(req, "meeting.created", "Meeting", meeting._id, { type: data.meetingType, participants: participantIds.length, placeholder: provider.placeholder });
  await notifyMeetingParticipants(meeting.toObject(), "invited", req.auth!.id);
  ok(res, { meeting: await serializeMeeting(meeting.toObject()) }, 201);
}));

meetingsRouter.get("/:id", requirePermission("meetings.view"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "meeting id");
  const meeting = await Meeting.findById(id).lean();
  if (!meeting) throw notFound("Meeting not found");
  await requireVisible(req.auth!, meeting);
  ok(res, { meeting: await serializeMeeting(meeting) });
}));

meetingsRouter.patch("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "meeting id");
  const meeting = await Meeting.findById(id).lean();
  if (!meeting) throw notFound("Meeting not found");
  await requireVisible(req.auth!, meeting);
  if (!canManage(req.auth!, meeting) && !(hasPermission(req.auth!, "meetings.update") && isAdminLike(req.auth!))) {
    if (!(oid(meeting.organizer) === req.auth!.id || isAdminLike(req.auth!))) throw forbidden("Only the organizer or an administrator can edit this meeting");
  }
  if (meeting.status === "cancelled") throw badRequest("This meeting was cancelled");
  const data = meetingPatchSchema.parse(req.body);
  const update: Record<string, unknown> = { updatedAt: new Date() };
  if (data.title !== undefined) update.title = data.title;
  if (data.description !== undefined) update.description = data.description;
  if (data.timezone !== undefined) update.timezone = data.timezone;
  if (data.location !== undefined) update.location = data.location;
  if (data.project !== undefined) update.project = data.project;
  const newStart = data.startAt ? new Date(data.startAt) : meeting.startAt;
  const newEnd = data.endAt ? new Date(data.endAt) : meeting.endAt;
  if (newEnd <= newStart) throw badRequest("End time must be after start time");
  if (data.startAt) { update.startAt = newStart; update.reminderSentAt = null; }
  if (data.endAt) update.endAt = newEnd;
  let addedParticipants: string[] = [];
  if (data.meetingLink !== undefined) {
    // Manual link flow: organizer created the meeting on Zoom/Meet themselves and pasted the join link back.
    const manual = validateManualLink(data.meetingLink, data.meetingType ?? meeting.meetingType);
    if (meeting.providerMeetingId) {
      await deleteProviderMeeting(meeting.meetingType, meeting.providerMeetingId, await resolveOrganizerAccessToken(req.auth!.id, meeting.meetingType === "zoom" ? "zoom" : "google"));
    }
    update.meetingLink = data.meetingLink;
    update.providerMeetingId = manual.providerMeetingId;
    update.linkIsPlaceholder = false;
    if (data.meetingType !== undefined) update.meetingType = data.meetingType;
  } else if (data.meetingType !== undefined && data.meetingType !== meeting.meetingType) {
    const participantIds = (meeting.participants ?? []).map((p: any) => oid(p.user));
    const newToken = await resolveOrganizerAccessToken(req.auth!.id, data.meetingType === "zoom" ? "zoom" : "google");
    const provider = await createProviderMeeting(data.meetingType, {
      title: data.title ?? meeting.title, description: data.description ?? meeting.description,
      startAt: newStart, endAt: newEnd, timezone: data.timezone ?? meeting.timezone,
      attendeeEmails: await attendeeEmails(participantIds),
    }, newToken);
    await deleteProviderMeeting(meeting.meetingType, meeting.providerMeetingId, await resolveOrganizerAccessToken(req.auth!.id, meeting.meetingType === "zoom" ? "zoom" : "google"));
    update.meetingType = data.meetingType;
    update.meetingLink = provider.link;
    update.providerMeetingId = provider.providerMeetingId;
    update.linkIsPlaceholder = provider.placeholder;
  } else if (data.startAt || data.endAt || data.title) {
    await updateProviderMeeting(meeting.meetingType, meeting.providerMeetingId, {
      title: data.title ?? meeting.title, description: data.description ?? meeting.description,
      startAt: newStart, endAt: newEnd, timezone: data.timezone ?? meeting.timezone,
      attendeeEmails: await attendeeEmails((meeting.participants ?? []).map((p: any) => oid(p.user))),
    }, await resolveOrganizerAccessToken(req.auth!.id, meeting.meetingType === "zoom" ? "zoom" : "google"));
  }
  if (data.participantIds !== undefined) {
    const cleaned = await cleanParticipants(data.participantIds, oid(meeting.organizer));
    const existingIds = (meeting.participants ?? []).map((p: any) => oid(p.user));
    addedParticipants = cleaned.filter((id) => !existingIds.includes(id));
    update.participants = cleaned.map((uid) => {
      const existing = (meeting.participants ?? []).find((p: any) => oid(p.user) === uid);
      return existing && typeof existing === "object" && "responseStatus" in existing
        ? { user: uid, responseStatus: existing.responseStatus, respondedAt: existing.respondedAt ?? null }
        : { user: uid, responseStatus: "invited" };
    });
    if (data.startAt || data.endAt) update.reminderSentAt = null;
  }
  await Meeting.updateOne({ _id: id }, update);
  const fresh = await Meeting.findById(id).lean();
  await auditFor(req, "meeting.updated", "Meeting", id, { fields: Object.keys(data) });
  await notifyMeetingParticipants(fresh, "updated", req.auth!.id);
  if (addedParticipants.length) await notifyMeetingParticipants(fresh, "invited", req.auth!.id, { onlyUserIds: addedParticipants });
  ok(res, { meeting: await serializeMeeting(fresh) });
}));

meetingsRouter.delete("/:id", asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "meeting id");
  const meeting = await Meeting.findById(id).lean();
  if (!meeting) throw notFound("Meeting not found");
  await requireVisible(req.auth!, meeting);
  const allowed = isAdminLike(req.auth!) || oid(meeting.organizer) === req.auth!.id || hasPermission(req.auth!, "meetings.delete");
  if (!allowed) throw forbidden("Only the organizer or an administrator can cancel this meeting");
  if (meeting.status !== "cancelled") {
    await deleteProviderMeeting(meeting.meetingType, meeting.providerMeetingId, await resolveOrganizerAccessToken(req.auth!.id, meeting.meetingType === "zoom" ? "zoom" : "google"));
    await Meeting.updateOne({ _id: id }, { status: "cancelled", updatedAt: new Date() });
    const fresh = await Meeting.findById(id).lean();
    await auditFor(req, "meeting.cancelled", "Meeting", id, {});
    await notifyMeetingParticipants(fresh, "cancelled", req.auth!.id);
  }
  ok(res, { cancelled: true });
}));

meetingsRouter.post("/:id/respond", requirePermission("meetings.view"), asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, "meeting id");
  const { status } = z.object({ status: z.enum(["accepted", "declined", "tentative"]) }).parse(req.body);
  const meeting = await Meeting.findById(id).lean();
  if (!meeting) throw notFound("Meeting not found");
  const idx = (meeting.participants ?? []).findIndex((p: any) => oid(p.user) === req.auth!.id);
  if (idx < 0) throw forbidden("Only invited participants can respond");
  await Meeting.updateOne({ _id: id, "participants._id": (meeting.participants as any)[idx]._id }, {
    $set: { [`participants.${idx}.responseStatus`]: status, [`participants.${idx}.respondedAt`]: new Date() },
  });
  await auditFor(req, "meeting.responded", "Meeting", id, { status });
  ok(res, { meeting: await serializeMeeting(await Meeting.findById(id).lean()) });
}));

meetingsRouter.post("/reminders/run", requirePermission("meetings.update"), asyncHandler(async (_req, res) => {
  ok(res, await runMeetingReminders());
}));

// ---------- Calendar overview (meetings + task deadlines + milestones in range) ----------
export const calendarRouter = Router();
calendarRouter.use(authenticate);
calendarRouter.get("/overview", requirePermission("meetings.view"), asyncHandler(async (req, res) => {
  const from = req.query.from ? new Date(String(req.query.from)) : new Date(new Date().setDate(new Date().getDate() - 7));
  const to = req.query.to ? new Date(String(req.query.to)) : new Date(Date.now() + 31 * 86400_000);
  if (isNaN(from.getTime()) || isNaN(to.getTime())) throw badRequest("Invalid from/to date");
  const ctx = req.auth!;
  const [meetings, tasksRaw, milestonesRaw] = await Promise.all([
    Meeting.find({ ...visibleMeetingFilter(ctx), status: "scheduled", startAt: { $gte: from, $lte: to } }).sort({ startAt: 1 }).limit(200).lean(),
    hasPermission(ctx, "tasks.view")
      ? Task.find({ $and: [await visibleTaskFilter(ctx), { dueDate: { $gte: from, $lte: to } }] }).sort({ dueDate: 1 }).limit(200).lean()
      : [],
    (async () => {
      const ids = await accessibleProjectIds(ctx);
      const filter: Record<string, unknown> = { dueDate: { $gte: from, $lte: to } };
      if (ids !== null) filter.project = { $in: ids };
      return Milestone.find(filter).sort({ dueDate: 1 }).limit(100).lean();
    })(),
  ]);
  const projectIds = [...new Set(milestonesRaw.map((m: any) => String(m.project)))];
  const projects = projectIds.length ? await Project.find({ _id: { $in: projectIds } }).select("name code").lean() : [];
  const pmap = new Map(projects.map((p: any) => [String(p._id), p]));
  ok(res, {
    from, to,
    meetings: await serializeMeetings(meetings),
    tasks: await serializeTasks(tasksRaw as any[]),
    milestones: milestonesRaw.map((m: any) => ({
      id: String(m._id), title: m.title, dueDate: m.dueDate ?? null, status: m.status,
      projectId: String(m.project), projectName: pmap.get(String(m.project))?.name ?? "", projectCode: pmap.get(String(m.project))?.code ?? "",
      completedAt: m.completedAt ?? null,
    })),
  });
}));
void RSVP_STATUSES;
