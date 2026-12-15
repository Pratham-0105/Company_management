import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Ban, CheckCircle2, Copy, MailPlus, Pencil, Plus, RotateCcw, Search, UserMinus } from "lucide-react";
import { api } from "../../lib/api";
import { useDepartments, useDesignations, useRoles, useTeams, deptName } from "../../lib/hooks";
import { useAuth } from "../../store/AuthContext";
import type { CurrentUser, EmployeeItem, Paged } from "../../lib/types";
import { cn, errMessage, fmtDate, titleCase } from "../../lib/utils";
import { Avatar, Badge, Button, ConfirmDialog, EmptyState, Field, Input, LoadingRows, Modal, Select, toast } from "../../components/ui";
import { UserSelect } from "../../components/pickers";

const STATUSES = ["active", "invited", "suspended", "deactivated", "archived"] as const;

const employeeSchema = z.object({
  fullName: z.string().min(1, "Name required").max(120),
  email: z.string().email("Valid email required"),
  password: z.string().max(128).optional(),
  roleId: z.string().min(1, "Role required"),
  departmentId: z.string().optional(), teamId: z.string().optional(),
  designation: z.string().max(120).optional(), managerId: z.string().optional(),
  phone: z.string().max(40).optional(), joiningDate: z.string().optional(),
  skills: z.string().max(500).optional(),
});

interface InvitationListItem { id: string; email: string; fullName: string; status: string; expiresAt: string; createdAt: string }

export default function AdminEmployees() {
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const departments = useDepartments();
  const [search, setSearch] = useState("");
  const [dept, setDept] = useState("");
  const [status, setStatus] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [editUser, setEditUser] = useState<EmployeeItem | null>(null);
  const [statusTarget, setStatusTarget] = useState<{ user: EmployeeItem; action: "suspended" | "active" | "deactivated" } | null>(null);
  const [reassignTo, setReassignTo] = useState("");

  const qs = new URLSearchParams({ limit: "100" });
  if (search.trim()) qs.set("search", search.trim());
  if (dept) qs.set("department", dept);
  if (status) qs.set("status", status);
  const employeesQ = useQuery({ queryKey: ["admin-employees", search, dept, status], queryFn: () => api.get<Paged<EmployeeItem>>(`/api/employees?${qs}`) });
  const invitesQ = useQuery({
    queryKey: ["invitations"],
    queryFn: () => api.get<InvitationListItem[]>("/api/employees/invitations/list"),
    enabled: hasPermission("users.invite"),
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["admin-employees"] });
    queryClient.invalidateQueries({ queryKey: ["employees"] });
    queryClient.invalidateQueries({ queryKey: ["invitations"] });
    queryClient.invalidateQueries({ queryKey: ["departments"] });
    queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
  };

  const statusMut = useMutation({
    mutationFn: (payload: { id: string; status: string; reassignTo?: string }) => api.patch(`/api/employees/${payload.id}/status`, { status: payload.status, reassignTo: payload.reassignTo || undefined }),
    onSuccess: (_d, vars) => { toast(`Employee ${vars.status === "active" ? "reactivated" : vars.status}.`); invalidate(); setStatusTarget(null); },
    onError: (e) => toast(errMessage(e), "error"),
  });

  const copyText = async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast("Copied."); } catch { toast("Copy failed — select and copy manually.", "error"); }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search employees…" className="input pl-9" />
        </div>
        <Select value={dept} onChange={(e) => setDept(e.target.value)} className="sm:w-52">
          <option value="">All departments</option>
          {(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </Select>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="sm:w-44">
          <option value="">All statuses</option>
          {STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
        </Select>
        {hasPermission("users.create", "users.invite") && <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" />Add / invite employee</Button>}
      </div>

      {employeesQ.isLoading ? <LoadingRows rows={5} /> : employeesQ.isError ? (
        <EmptyState title="Couldn't load employees" description={errMessage(employeesQ.error)} action={<Button onClick={() => employeesQ.refetch()}>Retry</Button>} />
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px]">
              <thead className="border-b border-ink-100 bg-ink-50/60">
                <tr><th className="th">Employee</th><th className="th">Designation</th><th className="th">Department</th><th className="th">Role</th><th className="th">Status</th><th className="th text-right">Actions</th></tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {(employeesQ.data?.items ?? []).map((e) => (
                  <tr key={e.id} className="hover:bg-ink-50">
                    <td className="td">
                      <span className="flex items-center gap-3">
                        <Avatar name={e.fullName} avatarUrl={e.avatarUrl} size="sm" />
                        <span><span className="block font-medium text-ink-900">{e.fullName}</span><span className="block text-xs text-ink-400">{e.email}{e.profile?.employeeCode ? ` · ${e.profile.employeeCode}` : ""}</span></span>
                      </span>
                    </td>
                    <td className="td">{e.profile?.designation || "—"}</td>
                    <td className="td">{deptName(typeof e.profile?.department === "string" || (e.profile?.department && typeof e.profile.department === "object") ? e.profile!.department as any : null, departments.data)}</td>
                    <td className="td">{e.role ? <Badge tone="blue">{e.role.name}</Badge> : "—"}</td>
                    <td className="td"><Badge tone={e.status === "active" ? "green" : e.status === "invited" ? "amber" : e.status === "suspended" ? "red" : "gray"}>{titleCase(e.status)}</Badge></td>
                    <td className="td">
                      <div className="flex justify-end gap-1">
                        {hasPermission("users.update") && <Button variant="ghost" size="sm" onClick={() => setEditUser(e)}><Pencil className="h-4 w-4" />Edit</Button>}
                        {hasPermission("users.deactivate") && e.status === "active" && <Button variant="ghost" size="sm" className="text-red-600 hover:bg-red-50" onClick={() => setStatusTarget({ user: e, action: "suspended" })}><Ban className="h-4 w-4" />Suspend</Button>}
                        {hasPermission("users.deactivate") && e.status === "suspended" && <Button variant="ghost" size="sm" onClick={() => setStatusTarget({ user: e, action: "active" })}><RotateCcw className="h-4 w-4" />Reactivate</Button>}
                        {hasPermission("users.deactivate") && ["active", "suspended", "invited"].includes(e.status) && <Button variant="dangerGhost" size="sm" onClick={() => { setStatusTarget({ user: e, action: "deactivated" }); setReassignTo(typeof e.profile?.manager === "object" && e.profile.manager ? (e.profile.manager as any).id ?? "" : ""); }}><UserMinus className="h-4 w-4" />Deactivate</Button>}
                      </div>
                    </td>
                  </tr>
                ))}
                {(employeesQ.data?.items ?? []).length === 0 && <tr><td className="td" colSpan={6}>No employees match.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {hasPermission("users.invite") && (
        <section className="card p-5">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink-950"><MailPlus className="h-4 w-4 text-ink-400" />Pending invitations</h3>
          {(invitesQ.data ?? []).filter((i) => i.status === "pending").length === 0 ? (
            <p className="text-sm text-ink-400">No pending invitations.</p>
          ) : (
            <ul className="divide-y divide-ink-100">
              {(invitesQ.data ?? []).filter((i) => i.status === "pending").map((inv) => (
                <li key={inv.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                  <span className="min-w-0 flex-1"><span className="font-medium text-ink-900">{inv.fullName || inv.email}</span> <span className="text-ink-400">· {inv.email} · expires {fmtDate(inv.expiresAt)}</span></span>
                  <Button variant="dangerGhost" size="sm" onClick={async () => {
                    try { await api.del(`/api/employees/invitations/${inv.id}`); toast("Invitation revoked."); invalidate(); }
                    catch (e) { toast(errMessage(e), "error"); }
                  }}>Revoke</Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {createOpen && (
        <EmployeeFormModal mode="create" onClose={() => setCreateOpen(false)} onDone={() => { setCreateOpen(false); invalidate(); }} onInviteLink={copyText} />
      )}
      {editUser && (
        <EmployeeFormModal mode="edit" employee={editUser} onClose={() => setEditUser(null)} onDone={() => { setEditUser(null); invalidate(); }} onInviteLink={copyText} />
      )}

      <Modal open={!!statusTarget} onClose={() => setStatusTarget(null)} title={
        statusTarget?.action === "deactivated" ? "Deactivate employee" : statusTarget?.action === "suspended" ? "Suspend employee" : "Reactivate employee"
      }>
        {statusTarget && (
          <div className="space-y-4">
            {statusTarget.action === "deactivated" ? (
              <>
                <p className="text-sm leading-relaxed text-ink-600">
                  <b className="text-ink-900">{statusTarget.user.fullName}</b> will lose access immediately and all sessions will be revoked.
                  Their files, tasks and messages are <b className="font-medium text-ink-900">preserved as company records</b>.
                  Optionally reassign their open tasks and owned projects to another employee:
                </p>
                <Field label="Reassign open work to (optional)"><UserSelect value={reassignTo} onChange={setReassignTo} placeholder="Keep unassigned / notify managers" excludeId={statusTarget.user.id} /></Field>
              </>
            ) : statusTarget.action === "suspended" ? (
              <p className="text-sm leading-relaxed text-ink-600"><b className="text-ink-900">{statusTarget.user.fullName}</b> will be signed out immediately and cannot sign in until reactivated. Their data is preserved.</p>
            ) : (
              <p className="text-sm leading-relaxed text-ink-600">Reactivate <b className="text-ink-900">{statusTarget.user.fullName}</b>? They will be able to sign in again (password reset may be required if they forgot it).</p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setStatusTarget(null)}>Cancel</Button>
              <Button
                variant={statusTarget.action === "active" ? "primary" : "danger"}
                loading={statusMut.isPending}
                onClick={() => statusMut.mutate({ id: statusTarget.user.id, status: statusTarget.action, reassignTo: statusTarget.action === "deactivated" ? reassignTo || undefined : undefined })}
              >
                {statusTarget.action === "deactivated" ? "Deactivate" : statusTarget.action === "suspended" ? "Suspend" : "Reactivate"}
              </Button>
            </div>
          </div>
        )}
      </Modal>
      <span className="hidden">{cn("")}</span>
    </div>
  );
}

function EmployeeFormModal({ mode, employee, onClose, onDone, onInviteLink }: {
  mode: "create" | "edit";
  employee?: EmployeeItem;
  onClose: () => void;
  onDone: () => void;
  onInviteLink: (t: string) => void;
}) {
  const { user: me } = useAuth();
  const roles = useRoles();
  const departments = useDepartments();
  const teams = useTeams();
  const designations = useDesignations();
  const [inviteMode, setInviteMode] = useState(true);
  const [result, setResult] = useState<{ url: string; emailed: boolean; kind: "invite" | "verify" } | null>(null);
  const [managerId, setManagerId] = useState<string>(() => {
    const m = employee?.profile?.manager;
    return m && typeof m === "object" ? ((m as any).id ?? "") : "";
  });
  const { register, handleSubmit, setValue, getValues, formState: { errors, isSubmitting } } = useForm<z.infer<typeof employeeSchema>>({
    resolver: zodResolver(employeeSchema),
    defaultValues: employee ? {
      fullName: employee.fullName, email: employee.email, roleId: employee.role?.id ?? "",
      departmentId: typeof employee.profile?.department === "string" ? employee.profile.department : (employee.profile?.department as any)?.id ?? "",
      teamId: typeof employee.profile?.team === "string" ? employee.profile.team : (employee.profile?.team as any)?.id ?? "",
      designation: employee.profile?.designation ?? "", managerId: "",
      phone: employee.profile?.phone ?? "", joiningDate: employee.profile?.joiningDate ? employee.profile.joiningDate.slice(0, 10) : "",
      skills: (employee.profile?.skills ?? []).join(", "),
    } : { roleId: "" },
  });
  // Pre-select the standard Employee role for new hires once roles load, so the
  // dropdown's visible selection and the form value can never disagree.
  useEffect(() => {
    if (mode === "create" && roles.data && !getValues("roleId")) {
      const emp = roles.data.find((r) => r.code === "employee");
      if (emp) setValue("roleId", emp.id, { shouldValidate: false });
    }
  }, [mode, roles.data, getValues, setValue]);

  const onSubmit = async (vals: z.infer<typeof employeeSchema>) => {
    if (mode === "create" && me && vals.email.trim().toLowerCase() === me.email.toLowerCase()) {
      toast("That email already belongs to your admin account. Enter the new employee's own email address.", "error");
      return;
    }
    const designationRef = designations.data?.find((d) => d.name.toLowerCase() === (vals.designation ?? "").trim().toLowerCase())?.id;
    const base = {
      fullName: vals.fullName, email: vals.email, roleId: vals.roleId,
      departmentId: vals.departmentId || null, teamId: vals.teamId || null,
      designation: vals.designation || undefined, designationRef: designationRef || null,
      managerId: managerId || null, phone: vals.phone || undefined,
      joiningDate: vals.joiningDate || undefined,
      skills: (vals.skills ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    };
    try {
      if (mode === "edit" && employee) {
        await api.patch(`/api/employees/${employee.id}`, base);
        toast("Employee updated.");
        onDone();
        return;
      }
      if (inviteMode) {
        const d = await api.post<{ inviteToken: string; acceptUrl: string; emailed?: boolean }>("/api/employees/invitations", base);
        setResult({ url: d.acceptUrl, emailed: !!d.emailed, kind: "invite" });
        return;
      }
      if (!vals.password || vals.password.length < 8) {
        toast("A temporary password of at least 8 characters is required, or use Invite mode.", "error");
        return;
      }
      const d = await api.post<{ verificationUrl: string | null; emailed?: boolean }>("/api/employees", { ...base, password: vals.password });
      if (d.verificationUrl) {
        setResult({ url: d.verificationUrl, emailed: !!d.emailed, kind: "verify" });
        return;
      }
      toast("Employee created.");
      onDone();
    } catch (e) { toast(errMessage(e), "error"); }
  };

  return (
    <Modal open onClose={onClose} title={mode === "edit" ? `Edit ${employee?.fullName ?? "employee"}` : "Add employee"} wide>
      {result ? (
        <div className="space-y-4">
          <div className={`flex items-start gap-3 rounded-xl border px-4 py-3 text-sm ${result.emailed ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-900"}`}>
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
            <p>
              {result.kind === "invite"
                ? result.emailed
                  ? "Invitation email sent to the employee — they'll use this link to set their password (valid 7 days)."
                  : "SMTP isn't configured, so no email was sent. Share this secure, single-purpose invite link directly with the employee (valid 7 days). Configure SMTP in Admin → Settings & Integrations to send automatically next time."
                : result.emailed
                  ? "Employee created and a confirmation email was sent — they must click the link in that email before signing in."
                  : "Employee created (pending email confirmation). No email was sent (SMTP not configured), so share this confirmation link directly — they must open it before signing in. It is valid for 24 hours."}
            </p>
          </div>
          <div className="flex gap-2">
            <Input readOnly value={result.url} className="font-mono text-xs" />
            <Button variant="secondary" onClick={() => onInviteLink(result.url)}><Copy className="h-4 w-4" />Copy</Button>
          </div>
          <div className="flex justify-end"><Button onClick={onDone}>Done</Button></div>
        </div>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          {mode === "create" && (
            <div className="flex rounded-lg border border-ink-200 p-1">
              <button type="button" onClick={() => setInviteMode(true)} className={cn("flex-1 rounded-md py-2 text-sm font-medium", inviteMode ? "bg-ink-900 text-white" : "text-ink-600")}>Invite by email link (recommended)</button>
              <button type="button" onClick={() => setInviteMode(false)} className={cn("flex-1 rounded-md py-2 text-sm font-medium", !inviteMode ? "bg-ink-900 text-white" : "text-ink-600")}>Create with temporary password</button>
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name" error={errors.fullName?.message}><Input placeholder="e.g. Priya Sharma" {...register("fullName")} autoFocus /></Field>
            <Field label="Company email" error={errors.email?.message}><Input type="email" placeholder="priya@company.com" {...register("email")} /></Field>
          </div>
          {mode === "create" && !inviteMode && (
            <Field label="Temporary password" error={errors.password?.message} hint="We'll email them a confirmation link — they must confirm before signing in, then can change this password in Profile."><Input type="text" placeholder="Min. 8 characters" {...register("password")} /></Field>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Role (permissions)" error={errors.roleId?.message} hint="Designation is separate from role. You cannot assign a role >= your own privilege.">
              <select className="input" {...register("roleId")}>
                <option value="">Select role…</option>
                {(roles.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.name} — {r.code} (privilege {r.privilegeLevel})</option>)}
              </select>
            </Field>
            <Field label="Designation (job title)">
              <Input placeholder="e.g. Flutter Developer" list="designation-list" {...register("designation")} />
              <datalist id="designation-list">{(designations.data ?? []).map((d) => <option key={d.id} value={d.name} />)}</datalist>
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Department"><Select {...register("departmentId")}><option value="">None</option>{(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
            <Field label="Team"><Select {...register("teamId")}><option value="">None</option>{(teams.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>
            <Field label="Reporting manager"><UserSelect value={managerId} onChange={setManagerId} placeholder="Select manager" excludeId={employee?.id ?? me?.id} /></Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Phone"><Input placeholder="+91 …" {...register("phone")} /></Field>
            <Field label="Joining date"><Input type="date" {...register("joiningDate")} /></Field>
            <Field label="Skills"><Input placeholder="React, Flutter…" {...register("skills")} /></Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={isSubmitting}>{mode === "edit" ? "Save changes" : inviteMode ? "Create invitation" : "Create employee"}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
