import { Meeting } from "../../models/Meeting.js";
import { User } from "../../models/User.js";
import { isAdminLike, type AuthUserContext } from "../../lib/permissions.js";
import { notifyMany } from "../../lib/notify.js";
import { sendMeetingEmail, type MeetingMailInfo } from "../../lib/mail.js";
import { userSummaryMap, withSummary } from "../../lib/userSummary.js";
import { MeetingConnection } from "../../models/MeetingConnection.js";
import { decryptToken, encryptToken } from "../../lib/tokenCrypto.js";
import { refreshGoogleAccessToken, refreshZoomAccessToken } from "../../services/meetingProviders.js";

/** Resolve a fresh access token for the organizer's own connected Google/Zoom account (undefined = not connected). */
export async function resolveOrganizerAccessToken(userId: string, provider: "google" | "zoom"): Promise<string | undefined> {
  const conn = await MeetingConnection.findOne({ user: userId, provider }).lean();
  if (!conn?.accessTokenEnc) return undefined;
  try {
    let access = decryptToken(conn.accessTokenEnc);
    if (!conn.expiresAt || new Date(conn.expiresAt).getTime() < Date.now() + 60_000) {
      const refresh = decryptToken(conn.refreshTokenEnc);
      if (provider === "zoom") {
        const r = await refreshZoomAccessToken(refresh);
        access = r.accessToken;
        await MeetingConnection.updateOne({ _id: conn._id }, {
          accessTokenEnc: encryptToken(r.accessToken),
          ...(r.refreshToken ? { refreshTokenEnc: encryptToken(r.refreshToken) } : {}),
          expiresAt: r.expiresAt, updatedAt: new Date(),
        });
      } else {
        const r = await refreshGoogleAccessToken(refresh);
        access = r.accessToken;
        await MeetingConnection.updateOne({ _id: conn._id }, { accessTokenEnc: encryptToken(r.accessToken), expiresAt: r.expiresAt, updatedAt: new Date() });
      }
    }
    return access;
  } catch (e) {
    console.error(`[meetings] organizer ${provider} token resolve failed:`, e instanceof Error ? e.message : e);
    return undefined;
  }
}

export const oid = (v: unknown) => (v ? String((v as any)._id ?? v) : "");

export function visibleMeetingFilter(ctx: AuthUserContext): Record<string, unknown> {
  if (isAdminLike(ctx)) return {};
  return { $or: [{ organizer: ctx.id }, { "participants.user": ctx.id }] };
}

export async function serializeMeeting(m: any) {
  const participantIds = (m.participants ?? []).map((p: any) => oid(p.user));
  const summaries = await userSummaryMap([oid(m.organizer), ...participantIds]);
  return {
    id: String(m._id),
    title: m.title,
    description: m.description ?? "",
    organizer: withSummary(m.organizer, summaries),
    participants: (m.participants ?? []).map((p: any) => ({
      user: withSummary(p.user, summaries),
      responseStatus: p.responseStatus ?? "invited",
      respondedAt: p.respondedAt ?? null,
    })),
    startAt: m.startAt,
    endAt: m.endAt,
    timezone: m.timezone ?? "Asia/Kolkata",
    meetingType: m.meetingType,
    meetingLink: m.meetingLink ?? "",
    linkIsPlaceholder: !!m.linkIsPlaceholder,
    location: m.location ?? "",
    project: m.project ? String(m.project._id ?? m.project) : null,
    status: m.status,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}
export async function serializeMeetings(list: any[]) {
  return Promise.all(list.map(serializeMeeting));
}

export function mailInfo(m: any, organizerName?: string): MeetingMailInfo {
  return {
    title: m.title, startAt: m.startAt, endAt: m.endAt, timezone: m.timezone,
    meetingType: m.meetingType, meetingLink: m.meetingLink, organizerName, description: m.description,
  };
}

/** Fan out in-app + email notifications about a meeting to all participants (except the actor). */
export async function notifyMeetingParticipants(
  meeting: any,
  action: "invited" | "updated" | "cancelled",
  actorId: string,
  extra?: { onlyUserIds?: string[] },
) {
  const participantIds = (meeting.participants ?? []).map((p: any) => oid(p.user)).filter((id: string) => id && id !== actorId);
  const targets = extra?.onlyUserIds ? participantIds.filter((id: string) => extra.onlyUserIds!.includes(id)) : participantIds;
  if (!targets.length) return;
  const [users, organizerSummary] = await Promise.all([
    User.find({ _id: { $in: targets } }).select("email").lean(),
    userSummaryMap([oid(meeting.organizer)]),
  ]);
  const organizerName = organizerSummary.get(oid(meeting.organizer))?.fullName;
  const info = mailInfo(meeting, organizerName);
  const titles: Record<string, string> = {
    invited: `Meeting invitation: ${meeting.title}`,
    updated: `Meeting updated: ${meeting.title}`,
    cancelled: `Meeting cancelled: ${meeting.title}`,
  };
  const typeMap: Record<string, string> = { invited: "meeting_invite", updated: "meeting_updated", cancelled: "meeting_cancelled" };
  await notifyMany(targets, {
    type: typeMap[action], title: titles[action], body: `${new Date(meeting.startAt).toISOString().slice(0, 16).replace("T", " ")} UTC · via ${meeting.meetingType === "zoom" ? "Zoom" : "Google Meet"}`,
    actor: actorId, entityType: "meeting", entityId: meeting._id, prefKey: "meetings",
  });
  const summaries = await userSummaryMap(targets);
  await Promise.allSettled(users.map((u: any) => sendMeetingEmail({
    to: u.email, name: summaries.get(String(u._id))?.fullName ?? u.email.split("@")[0], action, meeting: info,
  })));
}

/**
 * Reminder sweep: meetings starting within the next 30 minutes (and not yet
 * reminded) get a reminder email + in-app notification to participants.
 * Runs every 15 minutes from the server; also callable via tests/admin.
 */
export async function runMeetingReminders(now = new Date()): Promise<{ reminded: number }> {
  const soon = new Date(now.getTime() + 30 * 60_000);
  const due = await Meeting.find({
    status: "scheduled",
    reminderSentAt: null,
    startAt: { $gt: now, $lte: soon },
  }).lean();
  let reminded = 0;
  for (const m of due) {
    await Meeting.updateOne({ _id: m._id }, { reminderSentAt: now });
    const participantIds = (m.participants ?? []).map((p: any) => oid(p.user));
    const users = participantIds.length ? await User.find({ _id: { $in: participantIds } }).select("email").lean() : [];
    const summaries = await userSummaryMap(participantIds);
    const organizerName = (await userSummaryMap([oid(m.organizer)])).get(oid(m.organizer))?.fullName;
    const info = mailInfo(m, organizerName);
    await notifyMany(participantIds, {
      type: "meeting_reminder", title: `Starting soon: ${m.title}`, body: `Starts ${new Date(m.startAt).toISOString().slice(11, 16)} UTC — join via Calendar.`,
      actor: oid(m.organizer), entityType: "meeting", entityId: m._id, prefKey: "meetings",
    });
    await Promise.allSettled(users.map((u: any) => sendMeetingEmail({
      to: u.email, name: summaries.get(String(u._id))?.fullName ?? u.email.split("@")[0], action: "reminder", meeting: info,
    })));
    reminded++;
  }
  if (reminded) console.log(`[meetings] reminders sent for ${reminded} meeting(s)`);
  return { reminded };
}
