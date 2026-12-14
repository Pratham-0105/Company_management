import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Building2, Pencil, Plus, Tags, Trash2, Users } from "lucide-react";
import { api } from "../../lib/api";
import { useDepartments, useDesignations, useTeams, type DesignationItem, type TeamItem } from "../../lib/hooks";
import { useAuth } from "../../store/AuthContext";
import type { Department } from "../../lib/types";
import { errMessage, titleCase } from "../../lib/utils";
import { Badge, Button, ConfirmDialog, EmptyState, Field, Input, LoadingRows, Modal, Select, Tabs, Textarea, toast } from "../../components/ui";
import { UserSelect } from "../../components/pickers";

export default function AdminOrg() {
  const [tab, setTab] = useState("departments");
  return (
    <div>
      <Tabs value={tab} onChange={setTab} tabs={[
        { id: "departments", label: "Departments" },
        { id: "teams", label: "Teams" },
        { id: "designations", label: "Designations" },
      ]} />
      <div className="mt-4">
        {tab === "departments" && <DepartmentsSection />}
        {tab === "teams" && <TeamsSection />}
        {tab === "designations" && <DesignationsSection />}
      </div>
    </div>
  );
}

// ---------------- Departments ----------------
const deptSchema = z.object({
  name: z.string().min(1).max(120), code: z.string().min(1).max(40).regex(/^[a-z0-9_-]+$/i, "Letters, digits, _ or -"),
  description: z.string().max(1000).optional(),
});

function DepartmentsSection() {
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const departments = useDepartments();
  const [editing, setEditing] = useState<Department | "new" | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Department | null>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["departments"] });
  const deleteMut = useMutation({
    mutationFn: (d: Department) => api.del(`/api/departments/${d.id}`),
    onSuccess: () => { toast("Department archived."); setDeleteTarget(null); invalidate(); },
    onError: (e) => toast(errMessage(e), "error"),
  });

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <p className="text-sm text-ink-500">Departments organize people, files and channels. Empty departments can be archived.</p>
        {hasPermission("departments.manage") && <Button size="sm" onClick={() => setEditing("new")}><Plus className="h-4 w-4" />New department</Button>}
      </div>
      {departments.isLoading ? <LoadingRows rows={4} /> : (departments.data ?? []).length === 0 ? (
        <div className="card"><EmptyState icon={<Building2 className="h-6 w-6" />} title="No departments" description="Create your first department." /></div>
      ) : (
        <div className="card divide-y divide-ink-100 overflow-hidden">
          {(departments.data ?? []).map((d) => (
            <div key={d.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><Building2 className="h-5 w-5" /></span>
              <div className="min-w-0 flex-1">
                <p className="font-medium text-ink-900">{d.name} <span className="text-xs font-normal text-ink-400">({d.code})</span></p>
                <p className="truncate text-[13px] text-ink-500">{d.description || "No description."}{d.head ? ` · Head: ${d.head.fullName}` : ""}</p>
              </div>
              <Badge tone="gray">{d.employeeCount ?? 0} employees</Badge>
              {hasPermission("departments.manage") && (
                <span className="flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setEditing(d)}><Pencil className="h-4 w-4" />Edit</Button>
                  <Button variant="dangerGhost" size="sm" onClick={() => setDeleteTarget(d)}><Trash2 className="h-4 w-4" /></Button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {editing && <DepartmentModal department={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); invalidate(); }} />}
      <ConfirmDialog open={!!deleteTarget} title="Archive department?" message={`"${deleteTarget?.name}" can only be archived when it has no employees or active projects. Reassign them first if blocked.`} confirmLabel="Archive" loading={deleteMut.isPending}
        onCancel={() => setDeleteTarget(null)} onConfirm={() => deleteTarget && deleteMut.mutate(deleteTarget)} />
    </div>
  );
}

function DepartmentModal({ department, onClose, onDone }: { department?: Department; onClose: () => void; onDone: () => void }) {
  const departments = useDepartments();
  const [headId, setHeadId] = useState(department?.head?.id ?? "");
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<z.infer<typeof deptSchema>>({
    resolver: zodResolver(deptSchema),
    defaultValues: department ? { name: department.name, code: department.code, description: department.description ?? "" } : undefined,
  });
  const submit = async (vals: z.infer<typeof deptSchema>) => {
    try {
      const body = { name: vals.name, code: vals.code, description: vals.description || undefined, head: headId || null };
      if (department) await api.patch(`/api/departments/${department.id}`, body);
      else await api.post("/api/departments", body);
      toast(department ? "Department updated." : "Department created.");
      onDone();
    } catch (e) { toast(errMessage(e), "error"); }
  };
  return (
    <Modal open onClose={onClose} title={department ? "Edit department" : "New department"}>
      <form onSubmit={handleSubmit(submit)} className="space-y-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" error={errors.name?.message}><Input placeholder="e.g. Engineering" {...register("name")} autoFocus /></Field>
          <Field label="Code" error={errors.code?.message}><Input placeholder="engineering" {...register("code")} /></Field>
        </div>
        <Field label="Department head"><UserSelect value={headId} onChange={setHeadId} placeholder="Select head (optional)" /></Field>
        <Field label="Description"><Textarea rows={3} {...register("description")} /></Field>
        <p className="-mt-2 text-xs text-ink-400">The department head gets department-scoped management access in addition to their role.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isSubmitting}>{department ? "Save changes" : "Create department"}</Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------- Teams ----------------
const teamSchema = z.object({
  name: z.string().min(1).max(120), department: z.string().optional(), description: z.string().max(1000).optional(),
});

function TeamsSection() {
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const teamsQ = useTeams();
  const departments = useDepartments();
  const [editing, setEditing] = useState<TeamItem | "new" | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TeamItem | null>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["teams"] });
  const deleteMut = useMutation({
    mutationFn: (t: TeamItem) => api.del(`/api/teams/${t.id}`),
    onSuccess: () => { toast("Team archived."); setDeleteTarget(null); invalidate(); },
    onError: (e) => toast(errMessage(e), "error"),
  });
  const deptLabel = (id: string | null) => departments.data?.find((d) => d.id === id)?.name ?? "—";

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <p className="text-sm text-ink-500">Teams group people inside departments. Team leaders see their team's tasks.</p>
        {hasPermission("teams.manage", "departments.manage") && <Button size="sm" onClick={() => setEditing("new")}><Plus className="h-4 w-4" />New team</Button>}
      </div>
      {teamsQ.isLoading ? <LoadingRows rows={3} /> : (teamsQ.data ?? []).length === 0 ? (
        <div className="card"><EmptyState icon={<Users className="h-6 w-6" />} title="No teams yet" description="Create a team to group employees under a lead." /></div>
      ) : (
        <div className="card divide-y divide-ink-100 overflow-hidden">
          {(teamsQ.data ?? []).map((t) => (
            <div key={t.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-50 text-violet-600"><Users className="h-5 w-5" /></span>
              <div className="min-w-0 flex-1">
                <p className="font-medium text-ink-900">{t.name}</p>
                <p className="truncate text-[13px] text-ink-500">{deptLabel(t.department)}{t.description ? ` · ${t.description}` : ""}</p>
              </div>
              {hasPermission("teams.manage", "departments.manage") && (
                <span className="flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setEditing(t)}><Pencil className="h-4 w-4" />Edit</Button>
                  <Button variant="dangerGhost" size="sm" onClick={() => setDeleteTarget(t)}><Trash2 className="h-4 w-4" /></Button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {editing && (
        <TeamModal team={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); invalidate(); }} />
      )}
      <ConfirmDialog open={!!deleteTarget} title="Archive this team?" message={`Team "${deleteTarget?.name}" will be archived. Employees stay in the company.`} confirmLabel="Archive team" loading={deleteMut.isPending}
        onCancel={() => setDeleteTarget(null)} onConfirm={() => deleteTarget && deleteMut.mutate(deleteTarget)} />
    </div>
  );
}

function TeamModal({ team, onClose, onDone }: { team?: TeamItem; onClose: () => void; onDone: () => void }) {
  const departments = useDepartments();
  const [leadId, setLeadId] = useState(team?.lead ?? "");
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<z.infer<typeof teamSchema>>({
    resolver: zodResolver(teamSchema),
    defaultValues: team ? { name: team.name, department: team.department ?? "", description: team.description } : undefined,
  });
  const submit = async (vals: z.infer<typeof teamSchema>) => {
    try {
      const body = { name: vals.name, department: vals.department || null, description: vals.description || undefined, lead: leadId || null };
      if (team) await api.patch(`/api/teams/${team.id}`, body);
      else await api.post("/api/teams", body);
      toast(team ? "Team updated." : "Team created.");
      onDone();
    } catch (e) { toast(errMessage(e), "error"); }
  };
  return (
    <SimpleModal open onClose={onClose} title={team ? "Edit team" : "New team"}>
      <form onSubmit={handleSubmit(submit)} className="space-y-4" noValidate>
        <Field label="Team name" error={errors.name?.message}><Input placeholder="e.g. Mobile squad" {...register("name")} autoFocus /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Department"><Select {...register("department")}><option value="">None</option>{(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
          <Field label="Team lead"><UserSelect value={leadId} onChange={setLeadId} placeholder="Select lead" /></Field>
        </div>
        <Field label="Description"><Textarea rows={2} {...register("description")} /></Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isSubmitting}>{team ? "Save" : "Create team"}</Button>
        </div>
      </form>
    </SimpleModal>
  );
}

// ---------------- Designations ----------------
const desSchema = z.object({
  name: z.string().min(1).max(120), department: z.string().optional(),
  level: z.string().optional(),
});

function DesignationsSection() {
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const designationsQ = useDesignations();
  const departments = useDepartments();
  const [editing, setEditing] = useState<DesignationItem | "new" | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DesignationItem | null>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["designations"] });
  const deleteMut = useMutation({
    mutationFn: (d: DesignationItem) => api.del(`/api/designations/${d.id}`),
    onSuccess: () => { toast("Designation deleted."); setDeleteTarget(null); invalidate(); },
    onError: (e) => toast(errMessage(e), "error"),
  });
  const canManage = hasPermission("designations.manage", "departments.manage");

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <p className="max-w-2xl text-sm text-ink-500">Designations are job titles (e.g. “Flutter Developer”). They are <b className="font-medium text-ink-700">separate from roles</b> — a Flutter Developer can hold the Team Leader role.</p>
        {canManage && <Button size="sm" onClick={() => setEditing("new")}><Plus className="h-4 w-4" />New designation</Button>}
      </div>
      {designationsQ.isLoading ? <LoadingRows rows={3} /> : (designationsQ.data ?? []).length === 0 ? (
        <div className="card"><EmptyState icon={<Tags className="h-6 w-6" />} title="No designations" description="Seed creates common titles; add your own here." /></div>
      ) : (
        <div className="card divide-y divide-ink-100 overflow-hidden">
          {(designationsQ.data ?? []).map((d) => (
            <div key={d.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <span className="font-medium text-ink-900">{d.name}</span>
              <span className="text-[13px] text-ink-500">{departments.data?.find((x) => x.id === d.department)?.name ?? "All departments"}</span>
              <Badge tone="gray">Level {d.level}</Badge>
              <span className="flex-1" />
              {canManage && (
                <span className="flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setEditing(d)}><Pencil className="h-4 w-4" />Edit</Button>
                  <Button variant="dangerGhost" size="sm" onClick={() => setDeleteTarget(d)}><Trash2 className="h-4 w-4" /></Button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {editing && <DesignationModal designation={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); invalidate(); }} />}
      <ConfirmDialog open={!!deleteTarget} title="Delete designation?" message={`"${deleteTarget?.name}" will be deleted if no employees use it.`} confirmLabel="Delete" loading={deleteMut.isPending}
        onCancel={() => setDeleteTarget(null)} onConfirm={() => deleteTarget && deleteMut.mutate(deleteTarget)} />
    </div>
  );
}

function DesignationModal({ designation, onClose, onDone }: { designation?: DesignationItem; onClose: () => void; onDone: () => void }) {
  const departments = useDepartments();
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<z.infer<typeof desSchema>>({
    resolver: zodResolver(desSchema),
    defaultValues: designation ? { name: designation.name, department: designation.department ?? "", level: String(designation.level) } : { level: "0" },
  });
  const submit = async (vals: z.infer<typeof desSchema>) => {
    try {
      const body = { name: vals.name, department: vals.department || null, level: vals.level ? Number(vals.level) : 0 };
      if (designation) await api.patch(`/api/designations/${designation.id}`, body);
      else await api.post("/api/designations", body);
      toast(designation ? "Designation updated." : "Designation created.");
      onDone();
    } catch (e) { toast(errMessage(e), "error"); }
  };
  return (
    <SimpleModal open onClose={onClose} title={designation ? "Edit designation" : "New designation"}>
      <form onSubmit={handleSubmit(submit)} className="space-y-4" noValidate>
        <Field label="Title" error={errors.name?.message}><Input placeholder="e.g. Flutter Developer" {...register("name")} autoFocus /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Department"><Select {...register("department")}><option value="">Any</option>{(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
          <Field label="Level (0–100)"><Input type="number" min={0} max={100} {...register("level")} /></Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isSubmitting}>{designation ? "Save" : "Create"}</Button>
        </div>
      </form>
    </SimpleModal>
  );
}

function SimpleModal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode }) {
  return <Modal open={open} onClose={onClose} title={title}>{children}</Modal>;
}
void titleCase;
