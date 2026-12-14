import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Archive, ArrowLeft, Flag, FolderKanban, ListChecks, Plus, Search, UserPlus, Users } from "lucide-react";
import { api } from "../lib/api";
import { useDepartments, deptName } from "../lib/hooks";
import { useAuth } from "../store/AuthContext";
import type { Milestone, Paged, ProjectItem, ProjectMemberItem, TaskItem } from "../lib/types";
import { cn, errMessage, fmtDate, timeAgo, titleCase } from "../lib/utils";
import { Avatar, Badge, Button, ConfirmDialog, EmptyState, Field, Input, LoadingRows, Modal, PageHeader, ProgressBar, Select, Tabs, Textarea, toast } from "../components/ui";
import { UserMultiPicker, UserSelect } from "../components/pickers";
import { TASK_PRIORITIES } from "./Tasks";

const PROJECT_STATUSES = ["planning", "active", "on_hold", "completed", "archived"] as const;

const projectSchema = z.object({
  name: z.string().min(1, "Name required").max(200),
  code: z.string().max(30).optional(), description: z.string().max(10000).optional(),
  manager: z.string().optional(), department: z.string().optional(),
  visibility: z.enum(["private", "department", "company"]).default("private"),
  status: z.enum(PROJECT_STATUSES).default("planning"),
  priority: z.enum(TASK_PRIORITIES).default("medium"),
  startDate: z.string().optional(), targetDate: z.string().optional(), tags: z.string().max(300).optional(),
});

export function ProjectFormModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated?: (p: ProjectItem) => void }) {
  const departments = useDepartments();
  const [managerId, setManagerId] = useState("");
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const { register, handleSubmit, reset, formState: { errors, isSubmitting } } = useForm<z.infer<typeof projectSchema>>({
    resolver: zodResolver(projectSchema), defaultValues: { visibility: "private", status: "planning", priority: "medium" },
  });
  useEffect(() => { if (open) { reset({ visibility: "private", status: "planning", priority: "medium" }); setManagerId(""); setMemberIds([]); } }, [open, reset]);
  const onSubmit = async (vals: z.infer<typeof projectSchema>) => {
    try {
      const data = await api.post<{ project: ProjectItem }>("/api/projects", {
        name: vals.name, code: vals.code || undefined, description: vals.description || undefined,
        manager: managerId || undefined, department: vals.department || undefined,
        visibility: vals.visibility, status: vals.status, priority: vals.priority,
        startDate: vals.startDate || undefined, targetDate: vals.targetDate || undefined,
        tags: (vals.tags ?? "").split(",").map((s) => s.trim()).filter(Boolean),
        members: memberIds.map((userId) => ({ userId, role: "member" as const })),
      });
      toast("Project created.");
      onClose();
      onCreated?.(data.project);
    } catch (e) { toast(errMessage(e), "error"); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Create project" wide>
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
          <Field label="Project name" error={errors.name?.message}><Input placeholder="e.g. Website redesign" {...register("name")} autoFocus /></Field>
          <Field label="Code" hint="Auto-generated if blank"><Input placeholder="PRJ-100" {...register("code")} /></Field>
        </div>
        <Field label="Description"><Textarea rows={3} {...register("description")} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Department">
            <Select {...register("department")}><option value="">No department</option>{(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>
          </Field>
          <Field label="Visibility">
            <Select {...register("visibility")}><option value="private">Private (members only)</option><option value="department">Department</option><option value="company">Company-wide</option></Select>
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Project manager"><UserSelect value={managerId} onChange={setManagerId} placeholder="Select manager" /></Field>
          <Field label="Status"><Select {...register("status")}>{PROJECT_STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></Field>
        </div>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Field label="Priority"><Select {...register("priority")}>{TASK_PRIORITIES.map((p) => <option key={p} value={p}>{titleCase(p)}</option>)}</Select></Field>
          <Field label="Start date"><Input type="date" {...register("startDate")} /></Field>
          <Field label="Target date"><Input type="date" {...register("targetDate")} /></Field>
          <Field label="Tags"><Input placeholder="client, q1" {...register("tags")} /></Field>
        </div>
        <Field label="Team members"><UserMultiPicker value={memberIds} onChange={setMemberIds} placeholder="Add team members…" /></Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isSubmitting}>Create project</Button>
        </div>
      </form>
    </Modal>
  );
}

export default function ProjectsPage() {
  const { hasPermission } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [createOpen, setCreateOpen] = useState(params.get("new") === "1");
  const departments = useDepartments();
  const qs = new URLSearchParams({ limit: "100" });
  if (search.trim()) qs.set("search", search.trim());
  if (status) qs.set("status", status);
  const q = useQuery({ queryKey: ["projects", search, status], queryFn: () => api.get<Paged<ProjectItem>>(`/api/projects?${qs}`) });
  const projects = q.data?.items ?? [];

  return (
    <div>
      <PageHeader title="Projects" subtitle="Projects you own, manage, or are a member of (plus company-wide projects)."
        actions={hasPermission("projects.create") ? <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" />New project</Button> : undefined} />
      <div className="mb-4 flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search projects…" className="input pl-9" />
        </div>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="sm:w-48">
          <option value="">All statuses</option>
          {PROJECT_STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
        </Select>
      </div>
      {q.isLoading ? <LoadingRows rows={4} /> : q.isError ? (
        <EmptyState title="Couldn't load projects" description={errMessage(q.error)} action={<Button onClick={() => q.refetch()}>Retry</Button>} />
      ) : projects.length === 0 ? (
        <div className="card"><EmptyState icon={<FolderKanban className="h-6 w-6" />} title="No projects yet" description="Create a project or ask to be added to one." action={hasPermission("projects.create") ? <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" />New project</Button> : undefined} /></div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {projects.map((p) => (
            <Link key={p.id} to={`/projects/${p.id}`} className="card group p-5 transition-shadow hover:shadow-lg">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-ink-400">{p.code}</p>
                  <h3 className="mt-0.5 truncate font-semibold text-ink-950 group-hover:text-brand-700">{p.name}</h3>
                </div>
                <Badge tone={p.status === "active" ? "green" : p.status === "completed" ? "blue" : p.status === "on_hold" ? "amber" : "gray"}>{titleCase(p.status)}</Badge>
              </div>
              <p className="mt-2 line-clamp-2 min-h-[40px] text-sm text-ink-500">{p.description || "No description."}</p>
              <div className="mt-3 flex items-center justify-between text-xs text-ink-500">
                <span>{deptName(typeof p.department === "string" ? p.department : p.department, departments.data)}</span>
                <span>{p.progress}% complete</span>
              </div>
              <ProgressBar value={p.progress} className="mt-2" />
              <div className="mt-3 flex items-center justify-between text-xs text-ink-400">
                <span className="flex items-center gap-1"><Users className="h-3.5 w-3.5" />{p.memberCount} members</span>
                <span>{p.targetDate ? `Target ${fmtDate(p.targetDate)}` : "No target date"}</span>
              </div>
            </Link>
          ))}
        </div>
      )}
      <ProjectFormModal open={createOpen} onClose={() => { setCreateOpen(false); const p = new URLSearchParams(params); p.delete("new"); setParams(p, { replace: true }); }} onCreated={(p) => navigate(`/projects/${p.id}`)} />
    </div>
  );
}

interface ProjectDetailData {
  project: ProjectItem;
  members: ProjectMemberItem[];
  milestones: Milestone[];
  channels: { id: string; name: string; type: string }[];
  taskCounts: Record<string, number>;
}

export function ProjectDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, hasPermission } = useAuth();
  const [tab, setTab] = useState("overview");
  const [milestoneTitle, setMilestoneTitle] = useState("");
  const [milestoneDue, setMilestoneDue] = useState("");
  const [addMemberId, setAddMemberId] = useState("");
  const [confirmArchive, setConfirmArchive] = useState(false);

  const detail = useQuery({ queryKey: ["project", id], queryFn: () => api.get<ProjectDetailData>(`/api/projects/${id}`), enabled: !!id });
  const tasksQ = useQuery({
    queryKey: ["tasks", "project", id],
    queryFn: () => api.get<Paged<TaskItem>>(`/api/tasks?project=${id}&limit=100`),
    enabled: !!id,
  });
  const activityQ = useQuery({
    queryKey: ["project-activity", id],
    queryFn: () => api.get<{ id: string; action: string; actor: any; createdAt: string }[]>(`/api/projects/${id}/activity`),
    enabled: !!id && tab === "activity",
  });
  const departments = useDepartments();
  const invalidate = () => { queryClient.invalidateQueries({ queryKey: ["project", id] }); queryClient.invalidateQueries({ queryKey: ["projects"] }); };

  const patchMut = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch(`/api/projects/${id}`, body),
    onSuccess: () => { invalidate(); toast("Project updated."); },
    onError: (e) => toast(errMessage(e), "error"),
  });
  const archiveMut = useMutation({
    mutationFn: () => api.del(`/api/projects/${id}`),
    onSuccess: () => { toast("Project archived."); navigate("/projects"); },
    onError: (e) => toast(errMessage(e), "error"),
  });

  if (detail.isLoading) return <LoadingRows rows={6} />;
  if (detail.isError || !detail.data) {
    return <div className="card p-8 text-center"><p className="font-medium text-ink-900">Couldn't load this project</p><p className="mt-1 text-sm text-ink-500">{errMessage(detail.error)}</p><Button className="mt-4" variant="secondary" onClick={() => navigate("/projects")}><ArrowLeft className="h-4 w-4" />All projects</Button></div>;
  }
  const { project, members, milestones } = detail.data;
  const myMember = members.find((m) => m.user.id === user?.id);
  const canManage = ["super_admin", "admin"].includes(user?.role?.code ?? "") || project.owner?.id === user?.id || project.manager?.id === user?.id || ["owner", "manager"].includes(myMember?.role ?? "") || hasPermission("projects.update", "projects.manage_members");
  const canArchive = hasPermission("projects.delete") || project.owner?.id === user?.id || ["super_admin", "admin"].includes(user?.role?.code ?? "");
  const totalTasks = Object.values(detail.data.taskCounts).reduce((a, b) => a + b, 0);

  return (
    <div>
      <button onClick={() => navigate("/projects")} className="mb-4 flex items-center gap-1.5 text-sm text-ink-500 hover:text-ink-900"><ArrowLeft className="h-4 w-4" />All projects</button>
      <div className="card p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-ink-400">{project.code} · {deptName(typeof project.department === "string" ? project.department : project.department, departments.data)}</p>
            <h1 className="mt-1 text-2xl font-semibold text-ink-950">{project.name}</h1>
            <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-ink-600">{project.description || "No description yet."}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={project.status === "active" ? "green" : project.status === "completed" ? "blue" : "gray"}>{titleCase(project.status)}</Badge>
            <Badge tone={project.priority === "urgent" ? "red" : project.priority === "high" ? "orange" : "gray"}>{titleCase(project.priority)} priority</Badge>
            {canArchive && <Button variant="dangerGhost" size="sm" onClick={() => setConfirmArchive(true)}><Archive className="h-4 w-4" />Archive</Button>}
          </div>
        </div>
        <div className="mt-5 grid gap-4 sm:grid-cols-4">
          <MiniStat label="Progress" value={`${project.progress}%`} />
          <MiniStat label="Tasks" value={String(totalTasks)} sub={`${detail.data.taskCounts.completed ?? 0} completed`} />
          <MiniStat label="Members" value={String(members.length)} />
          <MiniStat label="Target date" value={fmtDate(project.targetDate)} sub={project.startDate ? `Started ${fmtDate(project.startDate)}` : undefined} />
        </div>
        <ProgressBar value={project.progress} className="mt-4 h-2.5" />
        <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-ink-600">
          <span className="flex items-center gap-2">Owner {project.owner && <><Avatar name={project.owner.fullName} avatarUrl={project.owner.avatarUrl} size="xs" />{project.owner.fullName}</>}</span>
          {project.manager && <span className="flex items-center gap-2">Manager <Avatar name={project.manager.fullName} avatarUrl={project.manager.avatarUrl} size="xs" />{project.manager.fullName}</span>}
          <span>Visibility: <span className="font-medium text-ink-900">{titleCase(project.visibility)}</span></span>
          {project.tags.length > 0 && <span className="flex gap-1.5">{project.tags.map((t) => <Badge key={t} tone="gray">{t}</Badge>)}</span>}
        </div>
        {canManage && (
          <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-ink-100 pt-4">
            <label className="text-[13px] font-medium text-ink-600">Status</label>
            <Select className="w-44" value={project.status} onChange={(e) => patchMut.mutate({ status: e.target.value })}>
              {PROJECT_STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
            </Select>
            <Link to={`/tasks?project=${project.id}&new=1`} className="text-[13px] font-medium text-brand-700 hover:underline">+ New task in this project</Link>
            <Link to={`/files?project=${project.id}`} className="text-[13px] font-medium text-brand-700 hover:underline">Project files →</Link>
          </div>
        )}
      </div>

      <div className="mt-4">
        <Tabs value={tab} onChange={setTab} tabs={[
          { id: "overview", label: "Overview & tasks" },
          { id: "milestones", label: `Milestones (${milestones.length})` },
          { id: "members", label: `Members (${members.length})` },
          { id: "activity", label: "Activity" },
        ]} />
      </div>

      <div className="mt-4">
        {tab === "overview" && (
          <div className="card overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-950"><ListChecks className="h-4 w-4 text-ink-400" />Tasks in this project</h2>
              <Link to={`/tasks?project=${project.id}`} className="text-[13px] font-medium text-brand-700 hover:underline">Open in Tasks →</Link>
            </div>
            {tasksQ.isLoading ? <div className="px-5 pb-5"><LoadingRows rows={3} /></div> : (tasksQ.data?.items ?? []).length === 0 ? (
              <p className="px-5 pb-6 text-sm text-ink-400">No tasks yet.{canManage && <> <Link className="text-brand-700 hover:underline" to={`/tasks?project=${project.id}&new=1`}>Create the first task</Link>.</>}</p>
            ) : (
              <ul className="divide-y divide-ink-100 border-t border-ink-100">
                {(tasksQ.data?.items ?? []).map((t) => (
                  <li key={t.id}>
                    <Link to={`/tasks/${t.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-ink-50">
                      <span className={cn("h-2 w-2 shrink-0 rounded-full", t.status === "completed" ? "bg-emerald-500" : t.overdue ? "bg-red-500" : "bg-brand-500")} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-ink-900">{t.title}</span>
                        <span className="block text-xs text-ink-400">{t.code} · due {fmtDate(t.dueDate)}</span>
                      </span>
                      <Badge tone="gray">{titleCase(t.status)}</Badge>
                      <span className="flex -space-x-1.5">{t.assignees.slice(0, 3).map((a) => <span key={a.id} className="rounded-full ring-2 ring-white"><Avatar name={a.fullName} avatarUrl={a.avatarUrl} size="xs" /></span>)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {detail.data.channels.length > 0 && (
              <div className="border-t border-ink-100 px-5 py-3 text-sm text-ink-500">
                Project channel: {detail.data.channels.map((c) => <Link key={c.id} className="font-medium text-brand-700 hover:underline" to={`/messages?channel=${c.id}`}>#{c.name}</Link>)}
              </div>
            )}
          </div>
        )}

        {tab === "milestones" && (
          <div className="space-y-3">
            {milestones.map((m) => (
              <div key={m.id} className="card flex flex-wrap items-center gap-3 p-4">
                <Flag className={cn("h-5 w-5", m.status === "completed" ? "text-emerald-600" : "text-ink-400")} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-ink-900">{m.title}</p>
                  <p className="text-xs text-ink-400">{m.dueDate ? `Due ${fmtDate(m.dueDate)}` : "No due date"}{m.description ? ` · ${m.description}` : ""}</p>
                </div>
                <Badge tone={m.status === "completed" ? "green" : m.status === "in_progress" ? "blue" : "gray"}>{titleCase(m.status)}</Badge>
                {canManage && (
                  <Select value={m.status} className="w-40" onChange={async (e) => {
                    try { await api.patch(`/api/projects/${project.id}/milestones/${m.id}`, { status: e.target.value }); toast("Milestone updated."); invalidate(); }
                    catch (err) { toast(errMessage(err), "error"); }
                  }}>
                    {["pending", "in_progress", "completed", "missed"].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
                  </Select>
                )}
              </div>
            ))}
            {milestones.length === 0 && <div className="card"><EmptyState icon={<Flag className="h-6 w-6" />} title="No milestones yet" description="Add milestones to track key delivery points." /></div>}
            {canManage && (
              <form className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-end" onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await api.post(`/api/projects/${project.id}/milestones`, { title: milestoneTitle, dueDate: milestoneDue || undefined });
                  setMilestoneTitle(""); setMilestoneDue(""); toast("Milestone added."); invalidate();
                } catch (err) { toast(errMessage(err), "error"); }
              }}>
                <div className="flex-1"><Field label="Milestone title"><Input value={milestoneTitle} onChange={(e) => setMilestoneTitle(e.target.value)} placeholder="e.g. Beta launch" required /></Field></div>
                <div className="sm:w-44"><Field label="Due date"><Input type="date" value={milestoneDue} onChange={(e) => setMilestoneDue(e.target.value)} /></Field></div>
                <Button type="submit" disabled={!milestoneTitle.trim()}><Plus className="h-4 w-4" />Add milestone</Button>
              </form>
            )}
          </div>
        )}

        {tab === "members" && (
          <div className="card overflow-hidden">
            <div className="divide-y divide-ink-100">
              {members.map((m) => (
                <div key={m.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <Avatar name={m.user.fullName} avatarUrl={m.user.avatarUrl} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-ink-900">{m.user.fullName}</p>
                    <p className="truncate text-xs text-ink-400">{m.user.email}</p>
                  </div>
                  <Badge tone={m.role === "owner" ? "violet" : m.role === "manager" ? "blue" : m.role === "viewer" ? "gray" : "green"}>{titleCase(m.role)}</Badge>
                  {canManage && m.user.id !== project.owner?.id && (
                    <div className="flex items-center gap-2">
                      <Select value={m.role} className="w-36" onChange={async (e) => {
                        try { await api.patch(`/api/projects/${project.id}/members/${m.user.id}`, { role: e.target.value }); invalidate(); }
                        catch (err) { toast(errMessage(err), "error"); }
                      }}>
                        {["manager", "member", "viewer"].map((r) => <option key={r} value={r}>{titleCase(r)}</option>)}
                      </Select>
                      <Button variant="dangerGhost" size="sm" onClick={async () => {
                        try { await api.del(`/api/projects/${project.id}/members/${m.user.id}`); toast("Member removed."); invalidate(); }
                        catch (err) { toast(errMessage(err), "error"); }
                      }}>Remove</Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
            {canManage && (
              <div className="flex flex-col gap-3 border-t border-ink-100 bg-ink-50/50 px-5 py-4 sm:flex-row sm:items-end">
                <div className="flex-1"><Field label="Add member"><UserSelect value={addMemberId} onChange={setAddMemberId} placeholder="Search employee…" /></Field></div>
                <Button disabled={!addMemberId} onClick={async () => {
                  try { await api.post(`/api/projects/${project.id}/members`, { userId: addMemberId, role: "member" }); setAddMemberId(""); toast("Member added."); invalidate(); }
                  catch (err) { toast(errMessage(err), "error"); }
                }}><UserPlus className="h-4 w-4" />Add member</Button>
              </div>
            )}
          </div>
        )}

        {tab === "activity" && (
          <div className="card p-5">
            {activityQ.isLoading ? <LoadingRows rows={4} /> : (activityQ.data ?? []).length === 0 ? (
              <p className="py-4 text-center text-sm text-ink-400">No project activity recorded yet.</p>
            ) : (
              <ul className="space-y-3">
                {(activityQ.data ?? []).map((a) => (
                  <li key={a.id} className="flex items-center gap-2.5 text-sm text-ink-600">
                    {a.actor && <Avatar name={a.actor.fullName} avatarUrl={a.actor.avatarUrl} size="xs" />}
                    <span className="flex-1"><span className="font-medium text-ink-900">{a.actor?.fullName ?? "System"}</span> · {titleCase(a.action.replace(/^project\./, "").replace(/_/g, " "))}</span>
                    <span className="text-xs text-ink-400">{timeAgo(a.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog open={confirmArchive} title="Archive this project?" message="The project and its history will be hidden from active lists. Tasks and files are preserved. You can restore it from the database/admin tools if needed." confirmLabel="Archive project" loading={archiveMut.isPending}
        onCancel={() => setConfirmArchive(false)} onConfirm={() => archiveMut.mutate()} />
    </div>
  );
}

function MiniStat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl bg-ink-50 px-4 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">{label}</p>
      <p className="mt-1 text-lg font-semibold text-ink-950">{value}</p>
      {sub && <p className="text-xs text-ink-500">{sub}</p>}
    </div>
  );
}
