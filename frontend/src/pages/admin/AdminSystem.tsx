import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Activity, CheckCircle2, FolderOpen, HardDrive, ScrollText, Search, Settings2, XCircle } from "lucide-react";
import { api } from "../../lib/api";
import { useAuth } from "../../store/AuthContext";
import type { EmployeeItem, Paged } from "../../lib/types";
import { errMessage, fileSize, fmtDateTime, titleCase } from "../../lib/utils";
import { Avatar, Badge, Button, EmptyState, Field, Input, LoadingRows, PageHeader, Select, StatCard, Textarea, toast } from "../../components/ui";

interface Overview {
  employees: { total: number; active: number; suspended: number; invited: number };
  pendingInvitations: number; departments: number;
  departmentBreakdown: { id: string; name: string; employees: number }[];
  projectsByStatus: Record<string, number>; overdueTasks: number;
  storageUsedBytes: number; storageQuotaBytes: number; fileCount: number; rolesInUse: number;
  recentAudit: { id: string; action: string; actor: any; entityType: string; entityId: string; createdAt: string }[];
}

export function AdminOverview() {
  const q = useQuery({ queryKey: ["admin-overview"], queryFn: () => api.get<Overview>("/api/admin/overview") });
  if (q.isLoading) return <LoadingRows rows={5} />;
  if (q.isError || !q.data) return <EmptyState title="Couldn't load overview" description={errMessage(q.error)} action={<Button onClick={() => q.refetch()}>Retry</Button>} />;
  const d = q.data;
  const activeProjects = d.projectsByStatus.active ?? 0;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="Employees" value={d.employees.active} sub={`${d.employees.total} total · ${d.employees.invited} invited`} />
        <StatCard label="Active projects" value={activeProjects} sub={`${Object.values(d.projectsByStatus).reduce((a, b) => a + b, 0)} total projects`} />
        <StatCard label="Overdue tasks" value={d.overdueTasks} sub={d.overdueTasks ? "Needs attention" : "All on track"} />
        <StatCard label="Storage used" value={fileSize(d.storageUsedBytes)} sub={d.storageQuotaBytes ? `of ${fileSize(d.storageQuotaBytes)} · ${d.fileCount} files` : `${d.fileCount} files`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-5">
          <h3 className="mb-3 text-sm font-semibold text-ink-950">Departments</h3>
          {d.departmentBreakdown.length === 0 ? <p className="text-sm text-ink-400">No departments yet.</p> : (
            <ul className="space-y-2">{d.departmentBreakdown.map((x) => (
              <li key={x.id} className="flex justify-between text-sm"><span className="text-ink-700">{x.name}</span><Badge tone="gray">{x.employees} employees</Badge></li>
            ))}</ul>
          )}
          <p className="mt-3 text-[13px] text-ink-500">{d.pendingInvitations} pending invitation(s) · {d.rolesInUse} role(s) in use · {d.employees.suspended} suspended account(s)</p>
        </div>
        <div className="card p-5">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink-950"><Activity className="h-4 w-4 text-ink-400" />Recent audit events</h3>
          <ul className="space-y-2">
            {d.recentAudit.map((a) => (
              <li key={a.id} className="flex items-center gap-2 text-[13px] text-ink-600">
                {a.actor && <Avatar name={a.actor.fullName} avatarUrl={a.actor.avatarUrl} size="xs" />}
                <span className="min-w-0 flex-1 truncate"><span className="font-medium text-ink-900">{a.actor?.fullName ?? "System"}</span> · {titleCase(a.action.replace(/_/g, " "))}</span>
                <span className="shrink-0 text-[11px] text-ink-400">{fmtDateTime(a.createdAt)}</span>
              </li>
            ))}
            {d.recentAudit.length === 0 && <li className="text-sm text-ink-400">No audit events yet.</li>}
          </ul>
        </div>
      </div>
    </div>
  );
}

interface AuditItem {
  id: string; action: string; actor: { fullName: string; avatarUrl?: string } | null; actorEmail: string;
  entityType: string; entityId: string; metadata: Record<string, unknown>; ip: string; createdAt: string;
}
const ENTITY_TYPES = ["", "User", "Department", "Team", "Role", "Project", "Task", "File", "Folder", "Channel", "Conversation", "KnowledgeDocument", "Announcement", "CompanySettings", "Session", "Message", "Invitation"];

export function AdminAudit() {
  const [search, setSearch] = useState("");
  const [action, setAction] = useState("");
  const [entityType, setEntityType] = useState("");
  const [limit, setLimit] = useState(50);
  const qs = new URLSearchParams({ limit: String(limit) });
  if (search.trim()) qs.set("search", search.trim());
  if (action.trim()) qs.set("action", action.trim());
  if (entityType) qs.set("entityType", entityType);
  const q = useQuery({ queryKey: ["audit-logs", search, action, entityType, limit], queryFn: () => api.get<Paged<AuditItem>>(`/api/admin/audit-logs?${qs}`) });
  const items = q.data?.items ?? [];
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by actor email…" className="input pl-9" />
        </div>
        <Input value={action} onChange={(e) => setAction(e.target.value)} placeholder="Action contains… (e.g. file)" className="sm:w-56" />
        <Select value={entityType} onChange={(e) => setEntityType(e.target.value)} className="sm:w-56">
          {ENTITY_TYPES.map((t) => <option key={t || "all"} value={t}>{t ? titleCase(t.replace(/([A-Z])/g, " $1").trim()) : "All entity types"}</option>)}
        </Select>
      </div>
      <p className="flex items-center gap-2 text-[13px] text-ink-500"><ScrollText className="h-4 w-4" />Audit logs are append-only from the UI. Login, employee, role, file, task and settings changes are recorded with actor and IP.</p>
      {q.isLoading ? <LoadingRows rows={6} /> : q.isError ? (
        <EmptyState title="Couldn't load audit logs" description={errMessage(q.error)} action={<Button onClick={() => q.refetch()}>Retry</Button>} />
      ) : items.length === 0 ? (
        <div className="card"><EmptyState icon={<ScrollText className="h-6 w-6" />} title="No audit events match" description="Try clearing the filters." /></div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px]">
              <thead className="border-b border-ink-100 bg-ink-50/60"><tr><th className="th">When</th><th className="th">Actor</th><th className="th">Action</th><th className="th">Entity</th><th className="th">IP</th></tr></thead>
              <tbody className="divide-y divide-ink-100">
                {items.map((a) => (
                  <tr key={a.id} className="hover:bg-ink-50">
                    <td className="td whitespace-nowrap text-[13px] text-ink-500">{fmtDateTime(a.createdAt)}</td>
                    <td className="td">
                      <span className="flex items-center gap-2">
                        {a.actor && <Avatar name={a.actor.fullName} avatarUrl={a.actor.avatarUrl} size="xs" />}
                        <span><span className="block text-[13px] font-medium text-ink-900">{a.actor?.fullName ?? a.actorEmail ?? "System"}</span>{a.actorEmail && <span className="block text-[11px] text-ink-400">{a.actorEmail}</span>}</span>
                      </span>
                    </td>
                    <td className="td"><Badge tone="gray">{a.action}</Badge></td>
                    <td className="td text-[13px]">{a.entityType ? `${a.entityType}${a.entityId ? ` · ${a.entityId.slice(0, 8)}…` : ""}` : "—"}</td>
                    <td className="td text-[13px] text-ink-500">{a.ip || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {q.data && q.data.pagination.total > items.length && (
            <div className="border-t border-ink-100 px-4 py-3 text-center"><Button variant="secondary" size="sm" onClick={() => setLimit((l) => l + 50)}>Load more ({items.length} of {q.data.pagination.total})</Button></div>
          )}
        </div>
      )}
    </div>
  );
}

interface StorageStatsFull {
  provider: string; providerAvailable: boolean; providerMessage?: string; usedBytes: number; quotaBytes: number; availableBytes: number | null;
  trashBytes: number; trashCount: number; fileCount: number; folderCount: number;
  byType: Record<string, { bytes: number; count: number }>;
  byDepartment: { department: string; bytes: number; count: number }[];
  byProject: { project: string; bytes: number; count: number }[];
  uploadMaxMb: number;
}

export function AdminStorage() {
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["storage-dashboard"], queryFn: () => api.get<StorageStatsFull>("/api/storage/dashboard") });
  const [quotaMb, setQuotaMb] = useState<string | null>(null);
  const [maxMb, setMaxMb] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (q.data && quotaMb === null) setQuotaMb(q.data.quotaBytes ? String(Math.round(q.data.quotaBytes / 1024 / 1024)) : "");
    if (q.data && maxMb === null) setMaxMb(String(q.data.uploadMaxMb));
  }, [q.data, quotaMb, maxMb]);

  const saveLimits = async () => {
    setSaving(true);
    try {
      await api.patch("/api/admin/settings", {
        storageQuotaBytes: quotaMb ? Math.round(Number(quotaMb) * 1024 * 1024) : 0,
        uploadMaxMb: maxMb ? Number(maxMb) : undefined,
      });
      toast("Storage limits saved.");
      queryClient.invalidateQueries({ queryKey: ["storage-dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
    } catch (e) { toast(errMessage(e), "error"); } finally { setSaving(false); }
  };

  if (q.isLoading) return <LoadingRows rows={5} />;
  if (q.isError || !q.data) return <EmptyState title="Couldn't load storage stats" description={errMessage(q.error)} action={<Button onClick={() => q.refetch()}>Retry</Button>} />;
  const d = q.data;
  const pct = d.quotaBytes ? Math.min(100, Math.round((d.usedBytes / d.quotaBytes) * 100)) : 0;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="Used" value={fileSize(d.usedBytes)} sub={d.quotaBytes ? `${pct}% of quota` : "No quota set"} />
        <StatCard label="Files" value={d.fileCount} sub={`${d.folderCount} folders`} />
        <StatCard label="Trash" value={fileSize(d.trashBytes)} sub={`${d.trashCount} item(s)`} />
        <StatCard label="Provider" value={titleCase(d.provider)} sub={d.providerAvailable ? "Healthy" : "Unavailable — see below"} />
      </div>
      {!d.providerAvailable && (
        <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <XCircle className="mt-0.5 h-5 w-5 shrink-0" />
          <p><b className="font-semibold">Storage provider is unavailable.</b> File metadata still loads, but uploads/downloads will return a clear error instead of silently failing. {d.providerMessage ?? ""}</p>
        </div>
      )}
      <div className="card p-5">
        <div className="mb-2 flex items-center justify-between text-sm"><span className="flex items-center gap-2 font-medium text-ink-900"><HardDrive className="h-4 w-4 text-ink-400" />Quota usage</span><span className="text-ink-500">{fileSize(d.usedBytes)}{d.quotaBytes ? ` / ${fileSize(d.quotaBytes)}` : ""}</span></div>
        <div className="h-3 overflow-hidden rounded-full bg-ink-100"><div className={`h-full rounded-full ${pct > 90 ? "bg-red-500" : pct > 70 ? "bg-amber-500" : "bg-brand-500"}`} style={{ width: `${d.quotaBytes ? pct : 0}%` }} /></div>
        <div className="mt-5 grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <Field label="Storage quota (MB, blank = unlimited)" hint="Enforced on upload against total active file bytes."><Input type="number" min={0} value={quotaMb ?? ""} onChange={(e) => setQuotaMb(e.target.value)} placeholder="Unlimited" disabled={!hasPermission("settings.manage")} /></Field>
          <Field label="Max upload per file (MB)"><Input type="number" min={1} value={maxMb ?? ""} onChange={(e) => setMaxMb(e.target.value)} disabled={!hasPermission("settings.manage")} /></Field>
          <Button onClick={() => void saveLimits()} loading={saving} disabled={!hasPermission("settings.manage")}>Save limits</Button>
        </div>
        {!hasPermission("settings.manage") && <p className="mt-2 text-xs text-ink-400">Saving limits requires the settings.manage permission.</p>}
        <p className="mt-3 text-xs text-ink-400">Provider is selected with STORAGE_PROVIDER (local | s3 | nextcloud) in backend/.env. See docs/ARCHITECTURE.md for migration.</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="card p-5"><h3 className="mb-3 text-sm font-semibold text-ink-950">By department</h3>
          {d.byDepartment.length === 0 ? <p className="text-sm text-ink-400">No department files.</p> : <ul className="space-y-2">{d.byDepartment.map((x) => <li key={x.department} className="flex justify-between text-sm"><span className="text-ink-700">{x.department}</span><span>{fileSize(x.bytes)} · {x.count}</span></li>)}</ul>}
        </div>
        <div className="card p-5"><h3 className="mb-3 text-sm font-semibold text-ink-950">By project</h3>
          {d.byProject.length === 0 ? <p className="text-sm text-ink-400">No project files.</p> : <ul className="space-y-2">{d.byProject.map((x) => <li key={x.project} className="flex justify-between text-sm"><span className="text-ink-700">{x.project}</span><span>{fileSize(x.bytes)} · {x.count}</span></li>)}</ul>}
        </div>
        <div className="card p-5"><h3 className="mb-3 text-sm font-semibold text-ink-950">By type</h3>
          <ul className="space-y-2">{Object.entries(d.byType).map(([k, v]) => <li key={k} className="flex justify-between text-sm"><span className="text-ink-700">{titleCase(k)}</span><span>{fileSize(v.bytes)} · {v.count}</span></li>)}{Object.keys(d.byType).length === 0 && <li className="text-sm text-ink-400">No files yet.</li>}</ul>
        </div>
      </div>
      <p className="text-[13px] text-ink-500">Manage day-to-day files in <Link className="font-medium text-brand-700 hover:underline" to="/files">Files</Link>. Storage bytes live in the configured backend — never in employee personal drives.</p>
    </div>
  );
}

const settingsSchema = z.object({
  companyName: z.string().min(1).max(120),
  logoUrl: z.string().max(1000).optional(), supportEmail: z.string().max(200).optional(),
  uploadMaxMb: z.string().optional(), storageQuotaMb: z.string().optional(),
  messageEditWindowMinutes: z.string().optional(),
  allowGoogleLogin: z.boolean().optional(), requireInviteApproval: z.boolean().optional(),
  fileRetentionDays: z.string().optional(),
});
interface CompanySettingsData {
  companyName: string; logoUrl: string; supportEmail: string; uploadMaxMb: number; storageQuotaBytes: number;
  messageEditWindowMinutes: number; allowGoogleLogin: boolean; requireInviteApproval: boolean; fileRetentionDays: number;
  googleTestUsersConfirmed?: string[]; googleOauthPublishingStatus?: string;
}
interface IntegrationItem { provider: string; label: string; enabled: boolean; configured: boolean; status: string; detail: string }

export function AdminSettings() {
  const queryClient = useQueryClient();
  const settingsQ = useQuery({ queryKey: ["admin-settings"], queryFn: () => api.get<{ settings: CompanySettingsData }>("/api/admin/settings") });
  const integrationsQ = useQuery({ queryKey: ["integrations"], queryFn: () => api.get<IntegrationItem[]>("/api/admin/integrations") });
  const employeesQ = useQuery({ queryKey: ["employees-for-google-checklist"], queryFn: () => api.get<Paged<EmployeeItem>>("/api/employees?limit=200") });
  const confirmedTestUsers = new Set((settingsQ.data?.settings.googleTestUsersConfirmed ?? []).map((e) => e.toLowerCase()));
  const pendingTestUsers = (employeesQ.data?.items ?? []).filter((e) => ["active", "invited"].includes(e.status) && !confirmedTestUsers.has(e.email.toLowerCase()));
  const markTestUserAdded = async (email: string) => {
    const current = settingsQ.data?.settings;
    if (!current) return;
    try {
      await api.patch("/api/admin/settings", {
        companyName: current.companyName,
        googleTestUsersConfirmed: [...new Set([...(current.googleTestUsersConfirmed ?? []), email.toLowerCase()])],
      });
      toast(`Marked ${email} as added in Google.`);
      queryClient.invalidateQueries({ queryKey: ["admin-settings"] });
    } catch (e) { toast(errMessage(e), "error"); }
  };
  const [testing, setTesting] = useState<string | null>(null);
  const { register, handleSubmit, setValue, formState: { isSubmitting } } = useForm<z.infer<typeof settingsSchema>>({ resolver: zodResolver(settingsSchema) });

  useEffect(() => {
    if (!settingsQ.data) return;
    const s = settingsQ.data.settings;
    setValue("companyName", s.companyName);
    setValue("logoUrl", s.logoUrl);
    setValue("supportEmail", s.supportEmail);
    setValue("uploadMaxMb", String(s.uploadMaxMb));
    setValue("storageQuotaMb", s.storageQuotaBytes ? String(Math.round(s.storageQuotaBytes / 1024 / 1024)) : "");
    setValue("messageEditWindowMinutes", String(s.messageEditWindowMinutes));
    setValue("allowGoogleLogin", s.allowGoogleLogin);
    setValue("requireInviteApproval", s.requireInviteApproval);
    setValue("fileRetentionDays", String(s.fileRetentionDays));
  }, [settingsQ.data, setValue]);

  const submit = async (vals: z.infer<typeof settingsSchema>) => {
    try {
      await api.patch("/api/admin/settings", {
        companyName: vals.companyName, logoUrl: vals.logoUrl || "", supportEmail: vals.supportEmail || "",
        uploadMaxMb: vals.uploadMaxMb ? Number(vals.uploadMaxMb) : undefined,
        storageQuotaBytes: vals.storageQuotaMb ? Math.round(Number(vals.storageQuotaMb) * 1024 * 1024) : 0,
        messageEditWindowMinutes: vals.messageEditWindowMinutes ? Number(vals.messageEditWindowMinutes) : undefined,
        allowGoogleLogin: !!vals.allowGoogleLogin, requireInviteApproval: !!vals.requireInviteApproval,
        fileRetentionDays: vals.fileRetentionDays ? Number(vals.fileRetentionDays) : undefined,
      });
      toast("Settings saved.");
      queryClient.invalidateQueries({ queryKey: ["admin-settings"] });
      queryClient.invalidateQueries({ queryKey: ["public-settings"] });
      queryClient.invalidateQueries({ queryKey: ["storage-dashboard"] });
    } catch (e) { toast(errMessage(e), "error"); }
  };

  const testIntegration = async (provider: string) => {
    setTesting(provider);
    try {
      const d = await api.post<{ healthy: boolean; message?: string }>(`/api/admin/integrations/${provider}/test`);
      toast(d.message ? `Healthy: ${d.message}` : "Integration check passed.");
    } catch (e) { toast(errMessage(e), "error"); } finally { setTesting(null); }
  };

  return (
    <div className="space-y-4">
      {settingsQ.isLoading ? <LoadingRows rows={4} /> : settingsQ.isError ? (
        <EmptyState title="Couldn't load settings" description={errMessage(settingsQ.error)} action={<Button onClick={() => settingsQ.refetch()}>Retry</Button>} />
      ) : (
        <form onSubmit={handleSubmit(submit)} className="card space-y-4 p-5 sm:p-6" noValidate>
          <h3 className="flex items-center gap-2 text-base font-semibold text-ink-950"><Settings2 className="h-5 w-5 text-ink-400" />Company settings</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Company name"><Input {...register("companyName")} /></Field>
            <Field label="Support email"><Input placeholder="support@company.com" {...register("supportEmail")} /></Field>
          </div>
          <Field label="Logo URL"><Input placeholder="https://… (shown on sign-in and sidebar)" {...register("logoUrl")} /></Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Max upload (MB)"><Input type="number" min={1} {...register("uploadMaxMb")} /></Field>
            <Field label="Storage quota (MB, blank = unlimited)"><Input type="number" min={0} placeholder="Unlimited" {...register("storageQuotaMb")} /></Field>
            <Field label="File retention in trash (days)"><Input type="number" min={1} {...register("fileRetentionDays")} /></Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Message edit window (minutes)"><Input type="number" min={0} {...register("messageEditWindowMinutes")} /></Field>
            <div className="space-y-2.5 pt-6">
              <label className="flex items-center gap-2 text-sm text-ink-700"><input type="checkbox" className="h-4 w-4 accent-brand-600" {...register("allowGoogleLogin")} /> Allow Google sign-in (when configured)</label>
              <label className="flex items-center gap-2 text-sm text-ink-700"><input type="checkbox" className="h-4 w-4 accent-brand-600" {...register("requireInviteApproval")} /> Require admin approval for new sign-ups (future)</label>
            </div>
          </div>
          <Button type="submit" loading={isSubmitting}>Save settings</Button>
        </form>
      )}

      <section className="card p-5 sm:p-6">
        <h3 className="mb-1 flex items-center gap-2 text-base font-semibold text-ink-950"><FolderOpen className="h-5 w-5 text-ink-400" />Integrations & storage providers</h3>
        <p className="mb-4 text-[13px] text-ink-500">Secrets are configured in <code className="rounded bg-ink-100 px-1 font-mono text-[12px]">backend/.env</code> and never shown here. Google OAuth is for sign-in only — it never owns company files.</p>
        {integrationsQ.isLoading ? <LoadingRows rows={3} /> : integrationsQ.isError ? (
          <p className="text-sm text-red-600">{errMessage(integrationsQ.error)}</p>
        ) : (
          <ul className="divide-y divide-ink-100">
            {(integrationsQ.data ?? []).map((i) => (
              <li key={i.provider} className="flex flex-wrap items-center gap-3 py-3">
                <span className={i.status === "healthy" || i.status === "configured" ? "text-emerald-600" : "text-ink-300"}>
                  {i.configured ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-ink-900">{i.label}</span>
                  <span className="block truncate text-xs text-ink-400">{i.detail}</span>
                </span>
                <Badge tone={i.enabled ? "green" : i.configured ? "blue" : "gray"}>{i.enabled ? "Active" : i.configured ? "Configured" : "Not configured"}</Badge>
                <Button variant="secondary" size="sm" loading={testing === i.provider} onClick={() => void testIntegration(i.provider)}>Test</Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {settingsQ.data?.settings.googleOauthPublishingStatus !== "production" && (
        <section className="card p-5 sm:p-6">
          <h3 className="mb-1 text-base font-semibold text-ink-950">Google test users checklist</h3>
          <p className="mb-3 text-[13px] leading-relaxed text-ink-500">
            While the Google OAuth app is in <b className="font-medium text-ink-700">Testing</b> mode, Google offers no API to add test users —
            each workspace user must be added manually in Google Cloud Console, otherwise their “Connect Google” fails with access blocked.
            New accounts automatically appear here (and Super Admins get a bell notification). Add the email in Google, then mark it done.
            Publishing the app (Audience → Publish app) removes this list entirely.
          </p>
          <a href="https://console.cloud.google.com/auth/audience" target="_blank" rel="noopener noreferrer" className="text-[13px] font-medium text-brand-700 hover:underline">
            Open Google Audience page →
          </a>
          {employeesQ.isLoading ? <p className="mt-3 text-sm text-ink-400">Loading employees…</p> : pendingTestUsers.length === 0 ? (
            <p className="mt-3 flex items-center gap-1.5 text-sm font-medium text-emerald-700"><CheckCircle2 className="h-4 w-4" />All workspace users are added as Google test users.</p>
          ) : (
            <ul className="mt-3 divide-y divide-ink-100">
              {pendingTestUsers.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center gap-2.5 py-2.5 text-sm">
                  <Avatar name={e.fullName} avatarUrl={e.avatarUrl} size="xs" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-ink-900">{e.fullName}</span>
                    <span className="block truncate text-xs text-ink-400">{e.email} · {titleCase(e.status)}</span>
                  </span>
                  <Button variant="secondary" size="sm" onClick={() => void markTestUserAdded(e.email)}>Mark added in Google</Button>
                </li>
              ))}
            </ul>
          )}
          {(settingsQ.data?.settings.googleTestUsersConfirmed ?? []).length > 0 && (
            <p className="mt-3 text-xs text-ink-400">{(settingsQ.data?.settings.googleTestUsersConfirmed ?? []).length} user(s) marked added: {(settingsQ.data?.settings.googleTestUsersConfirmed ?? []).join(", ")}</p>
          )}
        </section>
      )}
      <div className="hidden"><PageHeader title="" /></div>
    </div>
  );
}
