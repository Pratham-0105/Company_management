import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { CalendarDays, ChevronLeft, ChevronRight, KanbanSquare, List, Plus, Search } from "lucide-react";
import { api } from "../lib/api";
import { useAllProjects, useDepartments } from "../lib/hooks";
import { useAuth } from "../store/AuthContext";
import type { Paged, ProjectItem, TaskItem } from "../lib/types";
import { cn, errMessage, fmtDate, priorityTone, statusTone, titleCase, toInputDate, useDebouncedValue } from "../lib/utils";
import { Avatar, Badge, Button, EmptyState, Field, Input, LoadingRows, Modal, PageHeader, Select, Tabs, Textarea, toast } from "../components/ui";
import { UserMultiPicker } from "../components/pickers";

export const TASK_STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "completed", "cancelled"] as const;
export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;

const taskFormSchema = z.object({
  title: z.string().min(1, "Title is required").max(300),
  description: z.string().max(20000).optional(),
  project: z.string().optional(), department: z.string().optional(),
  priority: z.enum(TASK_PRIORITIES).default("medium"),
  status: z.enum(TASK_STATUSES).default("todo"),
  dueDate: z.string().optional(), startDate: z.string().optional(),
  estimatedHours: z.string().optional(), tags: z.string().max(300).optional(),
  recurrence: z.enum(["none", "daily", "weekly", "monthly"]).default("none"),
  checklistText: z.string().max(5000).optional(),
});
export type TaskFormValues = z.infer<typeof taskFormSchema>;

export function TaskFormModal({ open, onClose, initialProjectId, onCreated }: {
  open: boolean; onClose: () => void; initialProjectId?: string; onCreated?: (t: TaskItem) => void;
}) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const projects = useAllProjects();
  const departments = useDepartments();
  const [assignees, setAssignees] = useState<string[]>([]);
  const { register, handleSubmit, reset, formState: { errors, isSubmitting } } = useForm<TaskFormValues>({
    resolver: zodResolver(taskFormSchema),
    defaultValues: { priority: "medium", status: "todo", recurrence: "none", project: initialProjectId ?? "" },
  });
  useEffect(() => {
    if (open) {
      reset({ priority: "medium", status: "todo", recurrence: "none", project: initialProjectId ?? "", title: "", description: "", dueDate: "", startDate: "", estimatedHours: "", tags: "", checklistText: "" });
      setAssignees(user?.id ? [user.id] : []);
    }
  }, [open, initialProjectId, user?.id, reset]);

  const onSubmit = async (vals: TaskFormValues) => {
    try {
      const checklist = (vals.checklistText ?? "").split("\n").map((s) => s.replace(/^[-•\s]+/, "").trim()).filter(Boolean).map((title) => ({ title }));
      const tags = (vals.tags ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const data = await api.post<{ task: TaskItem }>("/api/tasks", {
        title: vals.title, description: vals.description || undefined,
        project: vals.project || undefined, department: vals.department || undefined,
        assigneeIds: assignees, priority: vals.priority, status: vals.status,
        dueDate: vals.dueDate || undefined, startDate: vals.startDate || undefined,
        estimatedHours: vals.estimatedHours ? Number(vals.estimatedHours) : undefined,
        tags, recurrence: vals.recurrence, checklist,
      });
      toast("Task created.");
      queryClient.invalidateQueries({ queryKey: ["tasks"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      onClose();
      onCreated?.(data.task);
    } catch (e) {
      toast(errMessage(e), "error");
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Create task" wide>
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <Field label="Title" error={errors.title?.message}><Input placeholder="What needs to be done?" {...register("title")} autoFocus /></Field>
        <Field label="Description"><Textarea rows={3} placeholder="Add details, context, acceptance criteria…" {...register("description")} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Project">
            <Select {...register("project")}>
              <option value="">No project</option>
              {(projects.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.code})</option>)}
            </Select>
          </Field>
          <Field label="Department">
            <Select {...register("department")}>
              <option value="">Auto / none</option>
              {(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Assignees" hint="You can assign one or more employees (requires assign permission for others).">
          <UserMultiPicker value={assignees} onChange={setAssignees} placeholder="Search employees…" />
        </Field>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Field label="Priority"><Select {...register("priority")}>{TASK_PRIORITIES.map((p) => <option key={p} value={p}>{titleCase(p)}</option>)}</Select></Field>
          <Field label="Status"><Select {...register("status")}>{TASK_STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></Field>
          <Field label="Start date"><Input type="date" {...register("startDate")} /></Field>
          <Field label="Due date"><Input type="date" {...register("dueDate")} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Estimated hours"><Input type="number" min="0" step="0.5" placeholder="0" {...register("estimatedHours")} /></Field>
          <Field label="Recurrence"><Select {...register("recurrence")}><option value="none">Does not repeat</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></Select></Field>
          <Field label="Tags (comma separated)"><Input placeholder="design, urgent-fix" {...register("tags")} /></Field>
        </div>
        <Field label="Checklist (one item per line)"><Textarea rows={3} placeholder={"Collect requirements\nDraft first version\nGet review"} {...register("checklistText")} /></Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isSubmitting}>Create task</Button>
        </div>
      </form>
    </Modal>
  );
}

export function TaskBadges({ task }: { task: TaskItem }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", statusTone(task.status))}>{titleCase(task.status)}</span>
      <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", priorityTone(task.priority))}>{titleCase(task.priority)}</span>
      {task.overdue && <span className="rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white">Overdue</span>}
    </span>
  );
}

export default function TasksPage({ defaultScope = "all" }: { defaultScope?: "my" | "all" }) {
  const { hasPermission } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<"list" | "kanban" | "calendar">("list");
  const [scope, setScope] = useState<string>(defaultScope === "my" ? "my" : (params.get("scope") ?? "all"));
  const [search, setSearch] = useState("");
  const debounced = useDebouncedValue(search);
  const [statusFilter, setStatusFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [projectFilter, setProjectFilter] = useState(params.get("project") ?? "");
  const [limit, setLimit] = useState(100);
  const [createOpen, setCreateOpen] = useState(false);
  const [calMonth, setCalMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const queryClient = useQueryClient();

  useEffect(() => { if (params.get("new") === "1") setCreateOpen(true); }, [params]);
  useEffect(() => { if (params.get("project")) setProjectFilter(params.get("project")!); }, [params]);

  const qs = new URLSearchParams();
  qs.set("limit", String(limit));
  if (scope !== "all") qs.set("scope", scope);
  if (debounced.trim()) qs.set("search", debounced.trim());
  if (statusFilter) qs.set("status", statusFilter);
  if (priorityFilter) qs.set("priority", priorityFilter);
  if (projectFilter) qs.set("project", projectFilter);
  if (view === "calendar") qs.set("dueBefore", new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 0, 23, 59).toISOString());

  const tasksQ = useQuery({
    queryKey: ["tasks", scope, debounced, statusFilter, priorityFilter, projectFilter, limit, view === "calendar" ? calMonth.toISOString() : ""],
    queryFn: () => api.get<Paged<TaskItem>>(`/api/tasks?${qs.toString()}`),
  });
  const projects = useAllProjects();
  const tasks = useMemo(() => {
    const items = tasksQ.data?.items ?? [];
    if (view !== "calendar") return items;
    return items.filter((t) => t.dueDate && new Date(t.dueDate).getFullYear() === calMonth.getFullYear() && new Date(t.dueDate).getMonth() === calMonth.getMonth());
  }, [tasksQ.data, view, calMonth]);

  const statusMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => api.patch(`/api/tasks/${id}`, { status }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["tasks"] }); queryClient.invalidateQueries({ queryKey: ["dashboard"] }); },
    onError: (e) => toast(errMessage(e), "error"),
  });

  const columns = TASK_STATUSES.filter((s) => s !== "cancelled");

  return (
    <div>
      <PageHeader
        title={defaultScope === "my" ? "My Tasks" : "Tasks"}
        subtitle={defaultScope === "my" ? "Work assigned to you, deadlines first." : "All tasks you are permitted to see."}
        actions={(
          <>
            <div className="flex rounded-lg border border-ink-200 bg-white p-1">
              {([["list", List, "List"], ["kanban", KanbanSquare, "Board"], ["calendar", CalendarDays, "Calendar"]] as const).map(([v, Icon, label]) => (
                <button key={v} onClick={() => setView(v as typeof view)} className={cn("flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] font-medium", view === v ? "bg-ink-900 text-white" : "text-ink-600 hover:bg-ink-100")}>
                  <Icon className="h-4 w-4" /><span className="hidden sm:inline">{label}</span>
                </button>
              ))}
            </div>
            {hasPermission("tasks.create") && <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" />New task</Button>}
          </>
        )}
      />

      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="flex flex-wrap gap-1.5">
          {[["my", "Assigned to me"], ["all", "All visible"], ["overdue", "Overdue"], ["created_by_me", "Created by me"]].map(([v, label]) => (
            <button key={v} onClick={() => setScope(v)} className={cn("rounded-full border px-3 py-1.5 text-[13px] font-medium", scope === v ? "border-ink-900 bg-ink-900 text-white" : "border-ink-200 bg-white text-ink-600 hover:bg-ink-50")}>{label}</button>
          ))}
        </div>
        <div className="relative flex-1 lg:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search tasks…" className="input pl-9" />
        </div>
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="lg:w-44">
          <option value="">All statuses</option>
          {TASK_STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
        </Select>
        <Select value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)} className="lg:w-40">
          <option value="">All priorities</option>
          {TASK_PRIORITIES.map((p) => <option key={p} value={p}>{titleCase(p)}</option>)}
        </Select>
        <Select value={projectFilter} onChange={(e) => { setProjectFilter(e.target.value); const p = new URLSearchParams(params); if (e.target.value) p.set("project", e.target.value); else p.delete("project"); setParams(p, { replace: true }); }} className="lg:w-52">
          <option value="">All projects</option>
          {(projects.data?.items ?? []).map((p: ProjectItem) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
      </div>

      {tasksQ.isLoading ? <LoadingRows rows={6} /> : tasksQ.isError ? (
        <EmptyState title="Couldn't load tasks" description={errMessage(tasksQ.error)} action={<Button onClick={() => tasksQ.refetch()}>Retry</Button>} />
      ) : tasks.length === 0 ? (
        <div className="card"><EmptyState icon={<List className="h-6 w-6" />} title="No tasks here" description="Try a different filter, or create a task to get started." action={hasPermission("tasks.create") ? <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" />New task</Button> : undefined} /></div>
      ) : view === "list" ? (
        <div className="card overflow-hidden">
          {/* Mobile: card list (no sideways-scrolling table) */}
          <div className="divide-y divide-ink-100 md:hidden">
            {tasks.map((t) => (
              <button key={t.id} onClick={() => navigate(`/tasks/${t.id}`)} className="w-full px-4 py-3.5 text-left active:bg-ink-50">
                <span className="flex items-start gap-2.5">
                  <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", t.priority === "urgent" ? "bg-red-500" : t.priority === "high" ? "bg-orange-500" : t.priority === "medium" ? "bg-amber-500" : "bg-ink-300")} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium leading-snug text-ink-900">{t.title}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge tone={t.status === "completed" ? "green" : t.status === "in_progress" || t.status === "in_review" ? "blue" : t.status === "blocked" ? "red" : "gray"}>{titleCase(t.status)}</Badge>
                      {t.overdue && <Badge tone="red">Overdue</Badge>}
                      {t.project && <span className="text-[11px] text-ink-400">{t.project.name}</span>}
                    </span>
                  </span>
                  <span className="flex shrink-0 -space-x-1.5">
                    {t.assignees.slice(0, 3).map((a) => <span key={a.id} className="rounded-full ring-2 ring-white"><Avatar name={a.fullName} avatarUrl={a.avatarUrl} size="xs" /></span>)}
                  </span>
                </span>
                <span className={cn("mt-1.5 block pl-4 text-xs", t.overdue ? "font-medium text-red-600" : "text-ink-400")}>
                  {t.dueDate ? `Due ${fmtDate(t.dueDate)}` : "No due date"}{t.code ? ` · ${t.code}` : ""}
                </span>
              </button>
            ))}
          </div>
          {/* Web/desktop: table */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[760px]">
              <thead className="border-b border-ink-100 bg-ink-50/60">
                <tr><th className="th">Task</th><th className="th">Status</th><th className="th">Priority</th><th className="th">Assignees</th><th className="th">Due</th><th className="th">Project</th></tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {tasks.map((t) => (
                  <tr key={t.id} className="cursor-pointer hover:bg-ink-50" onClick={() => navigate(`/tasks/${t.id}`)}>
                    <td className="td">
                      <p className="font-medium text-ink-900">{t.title}</p>
                      <p className="text-xs text-ink-400">{t.code}{t.tags.length ? ` · ${t.tags.join(", ")}` : ""}</p>
                    </td>
                    <td className="td"><Badge tone={statusTone(t.status).includes("emerald") ? "green" : statusTone(t.status).includes("brand") ? "blue" : statusTone(t.status).includes("red") ? "red" : statusTone(t.status).includes("amber") ? "amber" : "gray"}>{titleCase(t.status)}</Badge></td>
                    <td className="td"><Badge tone={t.priority === "urgent" ? "red" : t.priority === "high" ? "orange" : t.priority === "medium" ? "amber" : "gray"}>{titleCase(t.priority)}</Badge></td>
                    <td className="td">
                      <span className="flex -space-x-1.5">
                        {t.assignees.slice(0, 4).map((a) => <span key={a.id} className="ring-2 ring-white rounded-full"><Avatar name={a.fullName} avatarUrl={a.avatarUrl} size="xs" /></span>)}
                        {t.assignees.length > 4 && <span className="flex h-6 w-6 items-center justify-center rounded-full bg-ink-100 text-[10px] font-semibold text-ink-600 ring-2 ring-white">+{t.assignees.length - 4}</span>}
                        {t.assignees.length === 0 && <span className="text-xs text-ink-400">Unassigned</span>}
                      </span>
                    </td>
                    <td className={cn("td whitespace-nowrap", t.overdue ? "font-semibold text-red-600" : "")}>{fmtDate(t.dueDate)}{t.overdue && " · overdue"}</td>
                    <td className="td whitespace-nowrap text-ink-500">{t.project?.name ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {tasksQ.data && tasksQ.data.pagination.total > tasks.length && (
            <div className="border-t border-ink-100 px-4 py-3 text-center">
              <Button variant="secondary" size="sm" onClick={() => setLimit((l) => l + 100)}>Load more ({tasks.length} of {tasksQ.data.pagination.total})</Button>
            </div>
          )}
        </div>
      ) : view === "kanban" ? (
        <div className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-3">
          {columns.map((col) => {
            const colTasks = tasks.filter((t) => t.status === col);
            return (
              <div key={col}
                className="w-[85vw] max-w-[300px] shrink-0 snap-start rounded-xl border border-ink-200 bg-ink-100/50 p-2.5 sm:w-[280px]"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); const id = e.dataTransfer.getData("text/task-id"); if (id) statusMut.mutate({ id, status: col }); }}>
                <div className="mb-2 flex items-center justify-between px-1">
                  <p className="text-[13px] font-semibold text-ink-800">{titleCase(col)}</p>
                  <Badge tone="gray">{colTasks.length}</Badge>
                </div>
                <div className="space-y-2">
                  {colTasks.map((t) => (
                    <article key={t.id} draggable onDragStart={(e) => e.dataTransfer.setData("text/task-id", t.id)}
                      onClick={() => navigate(`/tasks/${t.id}`)} className="cursor-grab rounded-xl border border-ink-200 bg-white p-3 shadow-panel hover:border-ink-300 active:cursor-grabbing">
                      <p className="text-sm font-medium leading-snug text-ink-900">{t.title}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5"><TaskBadges task={t} /></div>
                      <div className="mt-2.5 flex items-center justify-between text-xs text-ink-400">
                        <span className="flex -space-x-1.5">
                          {t.assignees.slice(0, 3).map((a) => <span key={a.id} className="rounded-full ring-2 ring-white"><Avatar name={a.fullName} avatarUrl={a.avatarUrl} size="xs" /></span>)}
                        </span>
                        <span className={t.overdue ? "font-semibold text-red-600" : ""}>{t.dueDate ? fmtDate(t.dueDate) : "No due date"}</span>
                      </div>
                      {(t.checklist.length > 0 || t.subtasks.length > 0) && (
                        <p className="mt-2 text-[11px] text-ink-400">
                          {t.checklist.length > 0 && `${t.checklist.filter((c) => c.done).length}/${t.checklist.length} checklist `}
                          {t.subtasks.length > 0 && `· ${t.subtasks.filter((s) => s.status === "completed").length}/${t.subtasks.length} subtasks`}
                        </p>
                      )}
                    </article>
                  ))}
                  {colTasks.length === 0 && <p className="px-1 py-4 text-center text-xs text-ink-400">Drop tasks here</p>}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <CalendarView month={calMonth} setMonth={setCalMonth} tasks={tasks} />
      )}

      <TaskFormModal open={createOpen} onClose={() => { setCreateOpen(false); const p = new URLSearchParams(params); p.delete("new"); setParams(p, { replace: true }); }} initialProjectId={projectFilter || undefined} onCreated={(t) => navigate(`/tasks/${t.id}`)} />
    </div>
  );
}

function CalendarView({ month, setMonth, tasks }: { month: Date; setMonth: (d: Date) => void; tasks: TaskItem[] }) {
  const navigate = useNavigate();
  const year = month.getFullYear(), mon = month.getMonth();
  const firstDay = new Date(year, mon, 1).getDay();
  const daysInMonth = new Date(year, mon + 1, 0).getDate();
  const cells: (Date | null)[] = [];
  for (let i = 0; i < firstDay; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(year, mon, d));
  const byDay = new Map<string, TaskItem[]>();
  for (const t of tasks) {
    if (!t.dueDate) continue;
    const key = toInputDate(t.dueDate);
    byDay.set(key, [...(byDay.get(key) ?? []), t]);
  }
  const todayKey = toInputDate(new Date().toISOString());
  return (
    <div className="card p-4">
      <div className="mb-3 flex items-center justify-between">
        <Button variant="ghost" size="icon" onClick={() => setMonth(new Date(year, mon - 1, 1))} aria-label="Previous month"><ChevronLeft className="h-5 w-5" /></Button>
        <p className="font-semibold text-ink-950">{month.toLocaleString(undefined, { month: "long", year: "numeric" })}</p>
        <Button variant="ghost" size="icon" onClick={() => setMonth(new Date(year, mon + 1, 1))} aria-label="Next month"><ChevronRight className="h-5 w-5" /></Button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase text-ink-400">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <p key={d} className="py-1">{d}</p>)}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((d, i) => {
          if (!d) return <div key={`x${i}`} className="min-h-[84px] rounded-lg bg-ink-50/60" />;
          const key = toInputDate(d.toISOString());
          const dayTasks = byDay.get(key) ?? [];
          return (
            <div key={key} className={cn("min-h-[84px] rounded-lg border p-1.5", key === todayKey ? "border-brand-500 bg-brand-50/50" : "border-ink-100")}>
              <p className={cn("text-xs font-medium", key === todayKey ? "text-brand-700" : "text-ink-500")}>{d.getDate()}</p>
              <div className="mt-1 space-y-1">
                {dayTasks.slice(0, 3).map((t) => (
                  <button key={t.id} onClick={() => navigate(`/tasks/${t.id}`)} className={cn("block w-full truncate rounded px-1.5 py-0.5 text-left text-[11px] font-medium", t.overdue ? "bg-red-100 text-red-800" : "bg-brand-100 text-brand-800")} title={t.title}>{t.title}</button>
                ))}
                {dayTasks.length > 3 && <p className="px-1 text-[10px] text-ink-400">+{dayTasks.length - 3} more</p>}
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-ink-400">Tasks without a due date are not shown here. Switch to List/Board to see all tasks.</p>
    </div>
  );
}
