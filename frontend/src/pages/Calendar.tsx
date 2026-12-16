import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { CalendarCheck, CalendarDays, ChevronLeft, ChevronRight, Flag, ListChecks, Plus, Video, X } from "lucide-react";
import { api } from "../lib/api";
import { useAllProjects } from "../lib/hooks";
import { useAuth } from "../store/AuthContext";
import type { CalendarOverview, MeetingItem, TaskItem } from "../lib/types";
import { cn, errMessage, fmtDate, titleCase, toInputDate } from "../lib/utils";
import { Avatar, Badge, Button, ConfirmDialog, EmptyState, Field, Input, LoadingRows, Modal, PageHeader, Select, Textarea, toast } from "../components/ui";
import { UserMultiPicker } from "../components/pickers";
import { TaskFormModal } from "./Tasks";

const TIMEZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles", "Australia/Sydney", "UTC"];

function partsInTz(iso: string, tz: string): { date: string; time: string } {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
  } catch {
    return { date: toInputDate(iso), time: "10:00" };
  }
}
function fmtInTz(iso: string, tz: string, withDay = true): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: tz, ...(withDay ? { weekday: "short", day: "numeric", month: "short" } : {}),
      hour: "numeric", minute: "2-digit",
    }).format(new Date(iso));
  } catch { return fmtDate(iso); }
}

const meetingSchema = z.object({
  title: z.string().min(1, "Title required").max(300),
  description: z.string().max(5000).optional(),
  date: z.string().min(1, "Date required"),
  startTime: z.string().min(1, "Start required"),
  endTime: z.string().min(1, "End required"),
  timezone: z.string().max(60).optional(),
  meetingType: z.enum(["zoom", "google-meet"]),
  location: z.string().max(300).optional(),
  project: z.string().optional(),
}).refine((v) => v.endTime > v.startTime, { message: "End time must be after start time", path: ["endTime"] });

export interface MeetingIntegrationsStatus {
  google: { connected: boolean; email: string; expiresAt: string | null };
  zoom: { connected: boolean; email: string; expiresAt: string | null };
}

function MeetingFormModal({ open, onClose, editing, initialDate, integrationStatus, onConnect }: {
  open: boolean; onClose: () => void; editing?: MeetingItem | null; initialDate?: string;
  integrationStatus?: MeetingIntegrationsStatus; onConnect?: (provider: "google" | "zoom") => void;
}) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const projects = useAllProjects(50);
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata";
  const [participantIds, setParticipantIds] = useState<string[]>([]);
  const defaults = useMemo(() => {
    if (editing) {
      const s = partsInTz(editing.startAt, editing.timezone);
      const e = partsInTz(editing.endAt, editing.timezone);
      return { title: editing.title, description: editing.description, date: s.date, startTime: s.time, endTime: e.time, timezone: editing.timezone, meetingType: editing.meetingType as "zoom" | "google-meet", location: editing.location, project: editing.project ?? "" };
    }
    const base = initialDate ?? toInputDate(new Date().toISOString());
    return { title: "", description: "", date: base, startTime: "10:00", endTime: "11:00", timezone: browserTz, meetingType: "google-meet" as const, location: "", project: "" };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.id, initialDate]);
  const { register, handleSubmit, reset, watch, formState: { errors, isSubmitting } } = useForm<z.infer<typeof meetingSchema>>({
    resolver: zodResolver(meetingSchema),
    values: defaults,
  });
  const selectedType = watch("meetingType");

  // Component mounts fresh each time the dialog opens: seed the form once on mount.
  useEffect(() => {
    reset(defaults);
    setParticipantIds(editing ? editing.participants.map((p) => p.user.id) : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onSubmit = async (vals: z.infer<typeof meetingSchema>) => {
    const startAt = new Date(`${vals.date}T${vals.startTime}:00`).toISOString();
    const endAt = new Date(`${vals.date}T${vals.endTime}:00`).toISOString();
    const body = {
      title: vals.title, description: vals.description || undefined,
      startAt, endAt, timezone: vals.timezone || browserTz,
      meetingType: vals.meetingType, participantIds, location: vals.location || undefined,
      project: vals.project || null,
    };
    try {
      const data = editing
        ? await api.patch<{ meeting: MeetingItem }>(`/api/meetings/${editing.id}`, body)
        : await api.post<{ meeting: MeetingItem }>("/api/meetings", body);
      queryClient.invalidateQueries({ queryKey: ["calendar"] });
      queryClient.invalidateQueries({ queryKey: ["meetings"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      if (data.meeting.linkIsPlaceholder) {
        toast("Meeting saved with a placeholder link — add Zoom/Google Calendar credentials on the server to generate real join links.", "info");
      } else {
        toast(editing ? "Meeting updated — participants notified by email." : "Meeting scheduled — invitations sent by email.");
      }
      onClose();
    } catch (e) { toast(errMessage(e), "error"); }
  };

  return (
    <Modal open={open} onClose={() => { onClose(); }} title={editing ? "Edit meeting" : "Schedule meeting"} wide>
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <Field label="Title" error={errors.title?.message}><Input placeholder="e.g. Weekly sync" {...register("title")} autoFocus /></Field>
        <Field label="Description"><Textarea rows={3} placeholder="Agenda, notes, links for preparation…" {...register("description")} /></Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Date" error={errors.date?.message}><Input type="date" {...register("date")} /></Field>
          <Field label="Start time" error={errors.startTime?.message}><Input type="time" {...register("startTime")} /></Field>
          <Field label="End time" error={errors.endTime?.message}><Input type="time" {...register("endTime")} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Timezone">
            <Select {...register("timezone")}>
              {[...new Set([browserTz, ...TIMEZONES])].map((tz) => <option key={tz} value={tz}>{tz.replace("_", " ")}</option>)}
            </Select>
          </Field>
          <Field label="Related project (optional)">
            <Select {...register("project")}>
              <option value="">No project</option>
              {(projects.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
        </div>
        <div>
          <label className="label">Meeting option</label>
          <div className="grid grid-cols-2 gap-3">
            {([
              { id: "zoom", label: "Zoom", hint: "Zoom video meeting link" },
              { id: "google-meet", label: "Google Meet", hint: "Google Meet link via Calendar" },
            ] as const).map((opt) => (
              <label key={opt.id} className={cn("flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3.5 transition-colors", selectedType === opt.id ? "border-brand-500 bg-brand-50 ring-2 ring-brand-500/20" : "border-ink-200 hover:bg-ink-50")}>
                <input type="radio" value={opt.id} className="mt-0.5 accent-brand-600" {...register("meetingType")} />
                <span>
                  <span className="flex items-center gap-1.5 text-sm font-semibold text-ink-900"><Video className="h-4 w-4 text-brand-600" />{opt.label}</span>
                  <span className="mt-0.5 block text-xs text-ink-500">{opt.hint}</span>
                </span>
              </label>
            ))}
          </div>
          {(() => {
            const provider = selectedType === "zoom" ? "zoom" : "google";
            const st = provider === "zoom" ? integrationStatus?.zoom : integrationStatus?.google;
            const label = provider === "zoom" ? "Zoom" : "Google";
            if (st?.connected) {
              return <p className="mt-2 text-xs text-emerald-700">✓ Real {label} link will be created on your connected account{st.email ? ` (${st.email})` : ""} and emailed to participants.</p>;
            }
            return (
              <p className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <span>Your {label} account isn't connected — this meeting will save with a placeholder link.</span>
                {onConnect && <Button type="button" size="sm" variant="secondary" onClick={() => onConnect(provider)}>Connect {label}</Button>}
              </p>
            );
          })()}
        </div>
        <Field label="Participants" hint="They'll receive the invite by email + in-app notification.">
          <UserMultiPicker value={participantIds} onChange={setParticipantIds} placeholder="Search employees to invite…" excludeIds={user ? [user.id] : []} />
        </Field>
        <Field label="Location / notes (optional)"><Input placeholder="e.g. Office Room 2, or dial-in details" {...register("location")} /></Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isSubmitting}><CalendarCheck className="h-4 w-4" />{editing ? "Save changes" : "Schedule meeting"}</Button>
        </div>
      </form>
    </Modal>
  );
}

interface CalItem {
  kind: "meeting" | "task" | "milestone";
  id: string;
  title: string;
  whenLabel: string;
  dateKey: string;
  meeting?: MeetingItem;
  task?: TaskItem;
  projectId?: string;
  overdue?: boolean;
}

export default function CalendarPage() {
  const { hasPermission } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const today = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }, []);
  const [monthCursor, setMonthCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [view, setView] = useState<"month" | "agenda">("month");
  const [selectedDate, setSelectedDate] = useState<string>(toInputDate(today.toISOString()));
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<MeetingItem | null>(null);
  const [taskFormOpen, setTaskFormOpen] = useState(false);
  const [detailMeeting, setDetailMeeting] = useState<MeetingItem | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<MeetingItem | null>(null);

  const range = useMemo(() => {
    const start = new Date(monthCursor.getFullYear(), monthCursor.getMonth(), 1);
    start.setDate(start.getDate() - 7);
    const end = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 7);
    return { from: start.toISOString(), to: end.toISOString() };
  }, [monthCursor]);

  const overview = useQuery({
    queryKey: ["calendar", range.from, range.to],
    queryFn: () => api.get<CalendarOverview>(`/api/calendar/overview?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`),
  });

  const [searchParams, setSearchParams] = useSearchParams();
  const connQ = useQuery({
    queryKey: ["meeting-integrations"],
    queryFn: () => api.get<MeetingIntegrationsStatus>("/api/calendar/integrations/status"),
  });
  useEffect(() => {
    const connected = searchParams.get("connected");
    const connectError = searchParams.get("connect_error");
    if (connected) {
      toast(`${connected === "zoom" ? "Zoom" : "Google"} account connected — new meetings will generate real links on your account.`);
      connQ.refetch();
    }
    if (connectError) toast(`Could not connect ${connectError === "zoom" ? "Zoom" : "Google"} — please try again.`, "error");
    if (connected || connectError) {
      const p = new URLSearchParams(searchParams);
      p.delete("connected"); p.delete("connect_error");
      setSearchParams(p, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);
  const connectProvider = async (provider: "google" | "zoom") => {
    try {
      const d = await api.get<{ url: string }>(`/api/calendar/${provider}/connect-url`);
      window.open(d.url, "_blank", "width=720,height=780");
    } catch (e) { toast(errMessage(e), "error"); }
  };
  const disconnectMut = useMutation({
    mutationFn: (provider: "google" | "zoom") => api.del(`/api/calendar/${provider}`),
    onSuccess: () => { connQ.refetch(); toast("Account disconnected."); },
    onError: (e) => toast(errMessage(e), "error"),
  });

  const itemsByDay = useMemo(() => {
    const map = new Map<string, CalItem[]>();
    const push = (it: CalItem) => { map.set(it.dateKey, [...(map.get(it.dateKey) ?? []), it]); };
    for (const m of overview.data?.meetings ?? []) {
      push({ kind: "meeting", id: m.id, title: m.title, whenLabel: fmtInTz(m.startAt, m.timezone, false), dateKey: partsInTz(m.startAt, m.timezone).date, meeting: m });
    }
    for (const t of overview.data?.tasks ?? []) {
      if (!t.dueDate) continue;
      push({ kind: "task", id: t.id, title: t.title, whenLabel: fmtDate(t.dueDate), dateKey: t.dueDate.slice(0, 10), task: t, overdue: t.overdue });
    }
    for (const ms of overview.data?.milestones ?? []) {
      if (!ms.dueDate) continue;
      push({ kind: "milestone", id: ms.id, title: `${ms.title}`, whenLabel: fmtDate(ms.dueDate), dateKey: ms.dueDate.slice(0, 10), projectId: ms.projectId });
    }
    return map;
  }, [overview.data]);

  const agenda = useMemo(() => {
    const all = [...itemsByDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    return all.filter(([dateKey]) => dateKey >= toInputDate(new Date().toISOString()));
  }, [itemsByDay]);

  const cells = useMemo(() => {
    const first = new Date(monthCursor.getFullYear(), monthCursor.getMonth(), 1);
    const startOffset = first.getDay();
    const start = new Date(first); start.setDate(1 - startOffset);
    return Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  }, [monthCursor]);

  const respondMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => api.post<{ meeting: MeetingItem }>(`/api/meetings/${id}/respond`, { status }),
    onSuccess: (d) => { setDetailMeeting(d.meeting); queryClient.invalidateQueries({ queryKey: ["calendar"] }); toast("Response saved."); },
    onError: (e) => toast(errMessage(e), "error"),
  });
  const cancelMut = useMutation({
    mutationFn: (id: string) => api.del(`/api/meetings/${id}`),
    onSuccess: () => { toast("Meeting cancelled — participants notified by email."); setConfirmCancel(null); setDetailMeeting(null); queryClient.invalidateQueries({ queryKey: ["calendar"] }); queryClient.invalidateQueries({ queryKey: ["dashboard"] }); },
    onError: (e) => toast(errMessage(e), "error"),
  });

  const dayItems = itemsByDay.get(selectedDate) ?? [];
  const monthLabel = monthCursor.toLocaleString(undefined, { month: "long", year: "numeric" });

  const renderItem = (it: CalItem) => {
    const Icon = it.kind === "meeting" ? Video : it.kind === "task" ? ListChecks : Flag;
    const iconCls = it.kind === "meeting" ? "bg-brand-100 text-brand-700" : it.kind === "task" ? (it.overdue ? "bg-red-100 text-red-600" : "bg-amber-100 text-amber-700") : "bg-violet-100 text-violet-700";
    return (
      <button key={`${it.kind}-${it.id}`} className="flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-ink-50"
        onClick={() => {
          if (it.kind === "meeting" && it.meeting) setDetailMeeting(it.meeting);
          else if (it.kind === "task") navigate(`/tasks/${it.id}`);
          else if (it.projectId) navigate(`/projects/${it.projectId}`);
        }}>
        <span className={cn("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg", iconCls)}><Icon className="h-3.5 w-3.5" /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-ink-900">{it.title}</span>
          <span className="block text-[11px] text-ink-400">{it.whenLabel}{it.kind === "task" && it.task ? ` · ${titleCase(it.task.status)}` : ""}{it.overdue ? " · overdue" : ""}</span>
        </span>
      </button>
    );
  };

  return (
    <div>
      <PageHeader
        title="Calendar"
        subtitle="Meetings, task deadlines and project milestones — schedule here and participants get email + in-app notifications."
        actions={(
          <>
            <div className="flex rounded-lg border border-ink-200 bg-white p-1">
              <button onClick={() => setView("month")} className={cn("flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium", view === "month" ? "bg-ink-900 text-white" : "text-ink-600 hover:bg-ink-100")}><CalendarDays className="h-4 w-4" />Month</button>
              <button onClick={() => setView("agenda")} className={cn("flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium", view === "agenda" ? "bg-ink-900 text-white" : "text-ink-600 hover:bg-ink-100")}><ListChecks className="h-4 w-4" />Agenda</button>
            </div>
            {hasPermission("meetings.create") && (
              <Button onClick={() => { setEditing(null); setFormOpen(true); }}><Plus className="h-4 w-4" />Schedule meeting</Button>
            )}
          </>
        )}
      />

      <div className="card mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <span className="flex items-center gap-2 text-sm font-medium text-ink-900"><Video className="h-4 w-4 text-brand-600" />Your meeting accounts</span>
        {(["google", "zoom"] as const).map((provider) => {
          const st = provider === "google" ? connQ.data?.google : connQ.data?.zoom;
          const label = provider === "google" ? "Google" : "Zoom";
          return st?.connected ? (
            <span key={provider} className="flex items-center gap-2">
              <Badge tone="green">{label} connected{st.email ? ` · ${st.email}` : ""}</Badge>
              <Button variant="ghost" size="sm" onClick={() => disconnectMut.mutate(provider)}>Disconnect</Button>
            </span>
          ) : (
            <Button key={provider} variant="secondary" size="sm" onClick={() => void connectProvider(provider)}><Video className="h-3.5 w-3.5" />Connect {label}</Button>
          );
        })}
        <span className="w-full text-xs text-ink-400">Meeting links are created on your own connected account — participants join from the emailed link, no software needed on their side.</span>
      </div>

      {overview.isLoading ? <LoadingRows rows={6} /> : overview.isError ? (
        <EmptyState title="Couldn't load calendar" description={errMessage(overview.error)} action={<Button onClick={() => overview.refetch()}>Retry</Button>} />
      ) : view === "agenda" ? (
        <div className="card p-4">
          {agenda.length === 0 ? (
            <EmptyState icon={<CalendarDays className="h-6 w-6" />} title="Nothing upcoming" description="No meetings, deadlines or milestones in this period." />
          ) : (
            <div className="space-y-4">
              {agenda.slice(0, 14).map(([dateKey, items]) => (
                <div key={dateKey}>
                  <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-400">{fmtDate(`${dateKey}T12:00:00`)}</p>
                  <div className="space-y-0.5">{items.map(renderItem)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
          <div className="card p-4">
            <div className="mb-3 flex items-center justify-between">
              <Button variant="ghost" size="icon" onClick={() => setMonthCursor(new Date(monthCursor.getFullYear(), monthCursor.getMonth() - 1, 1))} aria-label="Previous month"><ChevronLeft className="h-5 w-5" /></Button>
              <p className="font-semibold text-ink-950">{monthLabel}</p>
              <div className="flex items-center gap-1">
                <Button variant="ghost" size="sm" onClick={() => { setMonthCursor(new Date(today.getFullYear(), today.getMonth(), 1)); setSelectedDate(toInputDate(today.toISOString())); }}>Today</Button>
                <Button variant="ghost" size="icon" onClick={() => setMonthCursor(new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 1))} aria-label="Next month"><ChevronRight className="h-5 w-5" /></Button>
              </div>
            </div>
            <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase text-ink-400">
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <p key={d} className="py-1">{d}</p>)}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {cells.map((d) => {
                const key = toInputDate(d.toISOString());
                const inMonth = d.getMonth() === monthCursor.getMonth();
                const dayItemsList = itemsByDay.get(key) ?? [];
                const isToday = key === toInputDate(today.toISOString());
                return (
                  <button key={key} onClick={() => setSelectedDate(key)}
                    className={cn("min-h-[86px] rounded-lg border p-1.5 text-left align-top transition-colors",
                      key === selectedDate ? "border-brand-500 bg-brand-50/70" : "border-ink-100 hover:border-ink-200",
                      !inMonth && "opacity-40", isToday && key !== selectedDate && "border-brand-300")}>
                    <span className={cn("text-xs font-medium", isToday ? "text-brand-700" : "text-ink-600")}>{d.getDate()}</span>
                    <span className="mt-1 block space-y-1">
                      {dayItemsList.slice(0, 3).map((it) => (
                        <span key={`${it.kind}-${it.id}`} className={cn("block truncate rounded px-1.5 py-0.5 text-[10px] font-medium",
                          it.kind === "meeting" ? "bg-brand-100 text-brand-800" : it.kind === "task" ? (it.overdue ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800") : "bg-violet-100 text-violet-800")}>
                          {it.kind === "meeting" ? `${it.whenLabel} ` : ""}{it.title}
                        </span>
                      ))}
                      {dayItemsList.length > 3 && <span className="block px-1 text-[10px] text-ink-400">+{dayItemsList.length - 3} more</span>}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="mt-3 flex flex-wrap gap-4 text-[11px] text-ink-500">
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded bg-brand-500" />Meeting</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded bg-amber-500" />Task deadline</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded bg-violet-500" />Milestone</span>
            </div>
          </div>

          <aside className="card h-fit p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink-950">{fmtDate(`${selectedDate}T12:00:00`)}</h3>
              <span className="flex gap-1.5">
                {hasPermission("tasks.create") && <Button variant="secondary" size="sm" onClick={() => setTaskFormOpen(true)}><Plus className="h-3.5 w-3.5" />Task</Button>}
                {hasPermission("meetings.create") && <Button size="sm" onClick={() => { setEditing(null); setFormOpen(true); }}><Plus className="h-3.5 w-3.5" />Meeting</Button>}
              </span>
            </div>
            {dayItems.length === 0 ? (
              <p className="py-6 text-center text-sm text-ink-400">Nothing scheduled this day.</p>
            ) : (
              <div className="space-y-0.5">{dayItems.map(renderItem)}</div>
            )}
          </aside>
        </div>
      )}

      {formOpen && (
        <MeetingFormModal
          open={formOpen}
          editing={editing}
          initialDate={selectedDate}
          integrationStatus={connQ.data}
          onConnect={(p) => void connectProvider(p)}
          onClose={() => { setFormOpen(false); setEditing(null); }}
        />
      )}
      {taskFormOpen && (
        <TaskFormModal open={taskFormOpen} onClose={() => setTaskFormOpen(false)} onCreated={(t) => navigate(`/tasks/${t.id}`)} />
      )}
      {detailMeeting && (
        <MeetingDetailModal
          meeting={detailMeeting}
          onClose={() => setDetailMeeting(null)}
          onEdit={() => { setEditing(detailMeeting); setDetailMeeting(null); setFormOpen(true); }}
          onCancel={() => setConfirmCancel(detailMeeting)}
          onRespond={(status) => respondMut.mutate({ id: detailMeeting.id, status })}
        />
      )}
      <ConfirmDialog
        open={!!confirmCancel}
        title="Cancel this meeting?"
        message={`"${confirmCancel?.title}" will be cancelled and all participants will be notified by email + in-app.`}
        confirmLabel="Cancel meeting"
        loading={cancelMut.isPending}
        onCancel={() => setConfirmCancel(null)}
        onConfirm={() => confirmCancel && cancelMut.mutate(confirmCancel.id)}
      />
    </div>
  );
}

function MeetingDetailModal({ meeting: m, onClose, onEdit, onCancel, onRespond }: {
  meeting: MeetingItem;
  onClose: () => void;
  onEdit: () => void;
  onCancel: () => void;
  onRespond: (status: string) => void;
}) {
  const { user, hasPermission } = useAuth();
  const isOrganizer = m.organizer?.id === user?.id;
  const isParticipant = m.participants.some((p) => p.user.id === user?.id);
  const myPart = m.participants.find((p) => p.user.id === user?.id);
  const canManage = isOrganizer || ["super_admin", "admin"].includes(user?.role?.code ?? "") || hasPermission("meetings.delete");
  const cancelled = m.status === "cancelled";
  return (
    <Modal open onClose={onClose} title={m.title} wide>
      <div className="space-y-4">
        {m.linkIsPlaceholder && !cancelled && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">
            Placeholder link — connect your {m.meetingType === "zoom" ? "Zoom" : "Google"} account using the “Your meeting accounts” card on the Calendar page, then edit/recreate this meeting to generate a real joinable link on your own account.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 text-sm text-ink-600">
          <Badge tone={m.meetingType === "zoom" ? "blue" : "green"}>{m.meetingType === "zoom" ? "Zoom" : "Google Meet"}</Badge>
          <span>{fmtInTz(m.startAt, m.timezone)} – {fmtInTz(m.endAt, m.timezone, false)} ({m.timezone.replace("_", " ")})</span>
          {cancelled && <Badge tone="red">Cancelled</Badge>}
        </div>
        {m.description && <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-700">{m.description}</p>}
        {m.location && <p className="text-sm text-ink-600">📍 {m.location}</p>}
        {m.project && <p className="text-sm text-ink-600">Project: <Link className="text-brand-700 hover:underline" to={`/projects/${m.project}`}>View project</Link></p>}
        <div>
          <p className="label">Organizer</p>
          <p className="flex items-center gap-2 text-sm text-ink-800">{m.organizer && <><Avatar name={m.organizer.fullName} avatarUrl={m.organizer.avatarUrl} size="xs" />{m.organizer.fullName}</>}</p>
        </div>
        <div>
          <p className="label">Participants ({m.participants.length})</p>
          {m.participants.length === 0 ? <p className="text-sm text-ink-400">No participants yet — just you.</p> : (
            <ul className="space-y-1.5">
              {m.participants.map((p) => (
                <li key={p.user.id} className="flex items-center gap-2 text-sm">
                  <Avatar name={p.user.fullName} avatarUrl={p.user.avatarUrl} size="xs" />
                  <span className="flex-1 truncate text-ink-800">{p.user.fullName}</span>
                  <Badge tone={p.responseStatus === "accepted" ? "green" : p.responseStatus === "declined" ? "red" : p.responseStatus === "tentative" ? "amber" : "gray"}>
                    {titleCase(p.responseStatus)}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
        {isParticipant && !cancelled && (
          <div className="flex flex-wrap items-center gap-2 border-t border-ink-100 pt-3">
            <span className="text-[13px] font-medium text-ink-600">Your response:</span>
            {(["accepted", "tentative", "declined"] as const).map((s) => (
              <Button key={s} size="sm" variant={myPart?.responseStatus === s ? "primary" : "secondary"} onClick={() => onRespond(s)}>
                {s === "accepted" ? "Accept" : s === "tentative" ? "Tentative" : "Decline"}
              </Button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-ink-100 pt-3">
          {canManage && !cancelled && <Button variant="secondary" onClick={onEdit}>Edit / reschedule</Button>}
          {canManage && !cancelled && <Button variant="dangerGhost" onClick={onCancel}><X className="h-4 w-4" />Cancel meeting</Button>}
          <span className="flex-1" />
          <Button variant="secondary" onClick={onClose}>Close</Button>
          {!cancelled && m.meetingLink && (
            <a href={m.meetingLink} target="_blank" rel="noopener noreferrer">
              <Button><Video className="h-4 w-4" />Join {m.meetingType === "zoom" ? "Zoom" : "Google Meet"}</Button>
            </a>
          )}
        </div>
      </div>
    </Modal>
  );
}
