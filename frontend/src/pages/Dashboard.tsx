import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CalendarClock, CheckCircle2, FolderKanban, FolderOpen, ListChecks, MessageSquare, Plus, Upload, Users, Video } from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../store/AuthContext";
import type { FileItem, MeetingItem, TaskItem } from "../lib/types";
import { fmtDate, priorityTone, timeAgo, titleCase, fileSize } from "../lib/utils";
import { Avatar, Badge, Button, EmptyState, LoadingRows, PageHeader, StatCard } from "../components/ui";

interface DashboardData {
  myTasks: { open: number; dueToday: number; overdue: number; completedThisWeek: number };
  activeProjects: number;
  upcomingDeadlines: TaskItem[];
  upcomingMeetings?: MeetingItem[];
  recentConversations: { id: string; type: string; name: string; otherUser: any; unreadCount: number; lastMessage: { body: string; createdAt: string } | null }[];
  recentFiles: FileItem[];
  notifications: { id: string; type: string; title: string; body: string; entityType: string; entityId: string; readAt: string | null; createdAt: string }[];
  unreadNotifications: number;
  recentActivity: { id: string; action: string; actor: any; entityType: string; createdAt: string }[];
  admin: {
    totalEmployees: number; activeEmployees: number; pendingInvitations: number;
    departments: { id: string; name: string; employees: number }[];
    storageUsedBytes: number; storageQuotaBytes: number; overdueAll: number; activeProjects: number;
  } | null;
}

export default function DashboardPage() {
  const { user, hasPermission } = useAuth();
  const navigate = useNavigate();
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api.get<DashboardData>("/api/dashboard/summary"),
    refetchInterval: 60_000,
  });

  if (isLoading) return (<><PageHeader title="Dashboard" /><LoadingRows rows={6} /></>);
  if (isError || !data) {
    return (
      <EmptyState icon={<AlertTriangle className="h-6 w-6" />} title="Couldn't load your dashboard"
        description={(error as Error)?.message ?? "Please try again."}
        action={<Button onClick={() => navigate(0)}>Retry</Button>} />
    );
  }

  const firstName = user?.fullName?.split(" ")[0] ?? "";

  return (
    <div>
      <PageHeader
        title={`Welcome back, ${firstName}`}
        subtitle="Here's what's happening across your workspace."
        actions={(
          <>
            {hasPermission("tasks.create") && <Button variant="secondary" onClick={() => navigate("/tasks?new=1")}><Plus className="h-4 w-4" />New task</Button>}
            {hasPermission("projects.create") && <Button variant="secondary" onClick={() => navigate("/projects?new=1")}><Plus className="h-4 w-4" />New project</Button>}
            {hasPermission("files.upload") && <Button onClick={() => navigate("/files?upload=1")}><Upload className="h-4 w-4" />Upload file</Button>}
          </>
        )}
      />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="My open tasks" value={data.myTasks.open} icon={<ListChecks className="h-5 w-5" />} sub="Assigned to you" />
        <StatCard label="Due today" value={data.myTasks.dueToday} icon={<CalendarClock className="h-5 w-5" />} sub="Needs attention today" />
        <StatCard label="Overdue" value={data.myTasks.overdue} icon={<AlertTriangle className="h-5 w-5" />} sub="Past due date" />
        <StatCard label="Done this week" value={data.myTasks.completedThisWeek} icon={<CheckCircle2 className="h-5 w-5" />} sub="Completed by you" />
      </div>

      {data.admin && (
        <div className="card mt-4 p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-ink-950">Company overview</h2>
            <Link to="/admin" className="text-[13px] font-medium text-brand-700 hover:underline">Open admin panel →</Link>
          </div>
          <div className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-5">
            <AdminStat label="Employees" value={`${data.admin.activeEmployees} active`} sub={`${data.admin.totalEmployees} total`} icon={<Users className="h-4 w-4" />} />
            <AdminStat label="Active projects" value={data.admin.activeProjects} icon={<FolderKanban className="h-4 w-4" />} />
            <AdminStat label="Overdue tasks" value={data.admin.overdueAll} icon={<AlertTriangle className="h-4 w-4" />} />
            <AdminStat label="Storage used" value={fileSize(data.admin.storageUsedBytes)} sub={data.admin.storageQuotaBytes ? `of ${fileSize(data.admin.storageQuotaBytes)}` : "no quota set"} icon={<FolderOpen className="h-4 w-4" />} />
            <AdminStat label="Pending invites" value={data.admin.pendingInvitations} icon={<Users className="h-4 w-4" />} />
          </div>
          {data.admin.departments.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2 border-t border-ink-100 pt-3">
              {data.admin.departments.map((d) => (
                <Badge key={d.id} tone="gray">{d.name}: {d.employees}</Badge>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <section className="card p-4 sm:p-5 lg:col-span-1">
          <SectionTitle title="Upcoming deadlines" action={<Link to="/my-tasks" className="text-[13px] font-medium text-brand-700 hover:underline">My tasks</Link>} />
          {data.upcomingDeadlines.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-400">Nothing due in the next 7 days.</p>
          ) : (
            <ul className="divide-y divide-ink-100">
              {data.upcomingDeadlines.map((t) => (
                <li key={t.id}>
                  <Link to={`/tasks/${t.id}`} className="flex items-center gap-3 py-2.5 hover:bg-ink-50">
                    <Badge tone={t.priority === "urgent" || t.priority === "high" ? "red" : t.priority === "medium" ? "amber" : "gray"}>{titleCase(t.priority)}</Badge>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink-900">{t.title}</span>
                      <span className="block text-xs text-ink-400">{fmtDate(t.dueDate)} · {titleCase(t.status)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 border-t border-ink-100 pt-3">
            <SectionTitle title="Upcoming meetings" action={<Link to="/calendar" className="text-[13px] font-medium text-brand-700 hover:underline">Calendar</Link>} />
            {(data.upcomingMeetings ?? []).length === 0 ? (
              <p className="py-3 text-center text-sm text-ink-400">No meetings scheduled.</p>
            ) : (
              <ul className="divide-y divide-ink-100">
                {(data.upcomingMeetings ?? []).map((m) => (
                  <li key={m.id} className="flex items-center gap-2.5 py-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand-700"><Video className="h-4 w-4" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink-900">{m.title}</span>
                      <span className="block text-xs text-ink-400">
                        {new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: m.timezone }).format(new Date(m.startAt))}
                        {" · "}{m.meetingType === "zoom" ? "Zoom" : "Google Meet"}
                      </span>
                    </span>
                    {m.meetingLink && (
                      <a href={m.meetingLink} target="_blank" rel="noopener noreferrer" className="shrink-0 rounded-lg bg-brand-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-brand-700">Join</a>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="card p-4 sm:p-5 lg:col-span-1">
          <SectionTitle title="Recent conversations" action={<Link to="/messages" className="text-[13px] font-medium text-brand-700 hover:underline">All messages</Link>} />
          {data.recentConversations.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-400">No conversations yet. Start one from Messages.</p>
          ) : (
            <ul className="divide-y divide-ink-100">
              {data.recentConversations.map((c) => (
                <li key={c.id}>
                  <Link to={`/messages?conversation=${c.id}`} className="flex items-center gap-3 py-2.5 hover:bg-ink-50">
                    <Avatar name={c.name || c.otherUser?.fullName || "?"} avatarUrl={c.otherUser?.avatarUrl} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink-900">{c.name}</span>
                      <span className="block truncate text-xs text-ink-400">{c.lastMessage?.body || "No messages yet"}</span>
                    </span>
                    <span className="text-right">
                      {c.lastMessage && <span className="block text-[11px] text-ink-400">{timeAgo(c.lastMessage.createdAt)}</span>}
                      {c.unreadCount > 0 && <Badge tone="red" className="mt-0.5">{c.unreadCount}</Badge>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3">
            <SectionTitle title="Recent files" action={<Link to="/files" className="text-[13px] font-medium text-brand-700 hover:underline">Open files</Link>} />
            {data.recentFiles.length === 0 ? (
              <p className="py-4 text-center text-sm text-ink-400">No files yet.</p>
            ) : (
              <ul className="space-y-1">
                {data.recentFiles.map((f) => (
                  <li key={f.id}>
                    <Link to={`/files?highlight=${f.id}`} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-ink-50">
                      <FolderOpen className="h-4 w-4 shrink-0 text-ink-400" />
                      <span className="min-w-0 flex-1 truncate text-ink-800">{f.name}</span>
                      <span className="shrink-0 text-xs text-ink-400">{fileSize(f.size)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="card p-4 sm:p-5 lg:col-span-1">
          <SectionTitle title="Notifications" action={<Link to="/notifications" className="text-[13px] font-medium text-brand-700 hover:underline">View all</Link>} icon={<MessageSquare className="hidden" />} />
          {data.notifications.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-400">You're all caught up.</p>
          ) : (
            <ul className="divide-y divide-ink-100">
              {data.notifications.map((n) => (
                <li key={n.id} className="py-2.5">
                  <Link to={n.entityType === "task" ? `/tasks/${n.entityId}` : n.entityType === "conversation" ? `/messages?conversation=${n.entityId}` : n.entityType === "project" ? `/projects/${n.entityId}` : "/notifications"} className="block hover:bg-ink-50">
                    <span className="flex items-center gap-2 text-sm font-medium text-ink-900">
                      {!n.readAt && <span className="h-2 w-2 shrink-0 rounded-full bg-brand-600" />}
                      <span className="truncate">{n.title}</span>
                    </span>
                    {n.body && <span className="mt-0.5 block truncate pl-4 text-[13px] text-ink-500">{n.body}</span>}
                    <span className="mt-0.5 block pl-4 text-[11px] text-ink-400">{timeAgo(n.createdAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 border-t border-ink-100 pt-3">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-ink-400">Workspace activity</p>
            {data.recentActivity.length === 0 ? <p className="text-sm text-ink-400">No activity yet.</p> : (
              <ul className="space-y-1.5">
                {data.recentActivity.map((a) => (
                  <li key={a.id} className="flex items-center gap-2 text-[13px] text-ink-600">
                    {a.actor && <Avatar name={a.actor.fullName} avatarUrl={a.actor.avatarUrl} size="xs" />}
                    <span className="min-w-0 flex-1 truncate"><span className="font-medium text-ink-800">{a.actor?.fullName ?? "System"}</span> · {titleCase(a.action.replace(/^(auth|employee|task|project|file)\./, ""))}</span>
                    <span className="shrink-0 text-[11px] text-ink-400">{timeAgo(a.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      <p className="mt-4 text-xs text-ink-400">{data.activeProjects} active project(s) · {formatPriorityHint(data)} <span className={priorityTone("medium") + " hidden"} /></p>
    </div>
  );
}

function formatPriorityHint(d: DashboardData): string {
  return d.myTasks.overdue > 0 ? `· ${d.myTasks.overdue} overdue task(s) need attention.` : "· No overdue tasks. Nice work.";
}
function SectionTitle({ title, action, icon }: { title: string; action?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-950">{icon}{title}</h2>
      {action}
    </div>
  );
}
function AdminStat({ label, value, sub, icon }: { label: string; value: React.ReactNode; sub?: string; icon: React.ReactNode }) {
  return (
    <div>
      <p className="flex items-center gap-1.5 text-xs font-medium text-ink-500"><span className="text-ink-400">{icon}</span>{label}</p>
      <p className="mt-1 text-lg font-semibold text-ink-950">{value}</p>
      {sub && <p className="text-xs text-ink-400">{sub}</p>}
    </div>
  );
}
