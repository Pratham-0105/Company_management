import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, FolderOpen } from "lucide-react";
import { api } from "../lib/api";
import type { UserSummary } from "../lib/types";
import { fileSize, fmtDate, titleCase } from "../lib/utils";
import { Avatar, Badge, Button, EmptyState, LoadingRows, PageHeader, ProgressBar, Tabs, toast } from "../components/ui";
import { useState } from "react";

interface TaskReport {
  total: number; completed: number; overdue: number;
  byStatus: Record<string, number>; byPriority: Record<string, number>;
  trend: { created: { date: string; count: number }[]; completed: { date: string; count: number }[] };
  openByEmployee: { user: UserSummary; open: number }[];
}
interface ProjectReport {
  total: number; byStatus: Record<string, number>; delayed: number;
  projects: { id: string; name: string; code: string; status: string; priority: string; targetDate: string | null; delayed: boolean; taskTotal: number; taskDone: number; progress: number }[];
}
interface EmployeeReport {
  totalEmployees: number; byStatus: Record<string, number>; byDepartment: Record<string, number>;
  workload: { user: { id: string; fullName: string; email: string }; designation: string; department: string | null; openTasks: number; completedTasks: number }[];
}
interface StorageReport { totalBytes: number; fileCount: number; byMimeType: Record<string, number> }

export default function ReportsPage() {
  const [tab, setTab] = useState("tasks");
  return (
    <div>
      <PageHeader title="Reports" subtitle="Workload and progress at a glance. Figures are scoped to what you're permitted to see — not individual productivity rankings." />
      <Tabs value={tab} onChange={setTab} tabs={[
        { id: "tasks", label: "Tasks" }, { id: "projects", label: "Projects" },
        { id: "employees", label: "Employees" }, { id: "storage", label: "Storage" },
      ]} />
      <div className="mt-4">
        {tab === "tasks" && <TasksReport />}
        {tab === "projects" && <ProjectsReport />}
        {tab === "employees" && <EmployeesReport />}
        {tab === "storage" && <StorageReportView />}
      </div>
    </div>
  );
}

function Bars({ data, max }: { data: { label: string; value: number; tone?: string }[]; max?: number }) {
  const m = max ?? Math.max(1, ...data.map((d) => d.value));
  if (data.length === 0) return <p className="text-sm text-ink-400">No data.</p>;
  return (
    <ul className="space-y-2">
      {data.map((d) => (
        <li key={d.label} className="flex items-center gap-3 text-sm">
          <span className="w-36 shrink-0 truncate text-ink-600">{d.label}</span>
          <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-ink-100">
            <span className={`block h-full rounded-full ${d.tone ?? "bg-brand-500"}`} style={{ width: `${Math.round((d.value / m) * 100)}%` }} />
          </span>
          <span className="w-10 shrink-0 text-right font-medium text-ink-800">{d.value}</span>
        </li>
      ))}
    </ul>
  );
}

function ReportShell({ q, isLoading, isError, error, children }: { q: { refetch: () => void }; isLoading: boolean; isError: boolean; error: unknown; children: React.ReactNode }) {
  if (isLoading) return <LoadingRows rows={5} />;
  if (isError) return <EmptyState title="Couldn't load this report" description={(error as Error)?.message ?? "You may not have the reports.view permission."} action={<Button onClick={() => q.refetch()}>Retry</Button>} />;
  return <>{children}</>;
}

function TasksReport() {
  const q = useQuery({ queryKey: ["report-tasks"], queryFn: () => api.get<TaskReport>("/api/reports/tasks") });
  const d = q.data;
  return (
    <ReportShell q={q} isLoading={q.isLoading} isError={q.isError} error={q.error}>
      {d && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Mini label="Total tasks" value={d.total} />
            <Mini label="Completed" value={d.completed} tone="text-emerald-700" />
            <Mini label="Overdue" value={d.overdue} tone={d.overdue ? "text-red-600" : ""} />
            <Mini label="Completion rate" value={d.total ? `${Math.round((d.completed / d.total) * 100)}%` : "—"} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card p-5"><h3 className="mb-3 text-sm font-semibold text-ink-950">By status</h3><Bars data={Object.entries(d.byStatus).map(([k, v]) => ({ label: titleCase(k), value: v }))} /></div>
            <div className="card p-5"><h3 className="mb-3 text-sm font-semibold text-ink-950">By priority</h3><Bars data={Object.entries(d.byPriority).map(([k, v]) => ({ label: titleCase(k), value: v, tone: k === "urgent" ? "bg-red-500" : k === "high" ? "bg-orange-500" : k === "medium" ? "bg-amber-500" : "bg-ink-300" }))} /></div>
          </div>
          <div className="card p-5">
            <h3 className="mb-1 text-sm font-semibold text-ink-950">Last 14 days — created vs completed</h3>
            <p className="mb-3 text-xs text-ink-400">Daily counts of tasks created and completed (server dates).</p>
            <TrendTable created={d.trend.created} completed={d.trend.completed} />
          </div>
          <div className="card p-5">
            <h3 className="mb-3 text-sm font-semibold text-ink-950">Open workload by employee</h3>
            <p className="mb-3 text-xs text-ink-400">For balancing assignments — not a performance ranking.</p>
            {d.openByEmployee.length === 0 ? <p className="text-sm text-ink-400">No open tasks.</p> : (
              <ul className="space-y-2">
                {d.openByEmployee.map((r) => (
                  <li key={r.user.id} className="flex items-center gap-2.5 text-sm">
                    <Avatar name={r.user.fullName} avatarUrl={r.user.avatarUrl} size="xs" />
                    <span className="w-44 shrink-0 truncate font-medium text-ink-800">{r.user.fullName}</span>
                    <Badge tone={r.open >= 10 ? "red" : r.open >= 5 ? "amber" : "gray"}>{r.open} open</Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </ReportShell>
  );
}

function TrendTable({ created, completed }: { created: { date: string; count: number }[]; completed: { date: string; count: number }[] }) {
  const dates = [...new Set([...created.map((c) => c.date), ...completed.map((c) => c.date)])].sort();
  if (dates.length === 0) return <p className="text-sm text-ink-400">No activity in the last 14 days.</p>;
  const cm = new Map(created.map((c) => [c.date, c.count]));
  const dm = new Map(completed.map((c) => [c.date, c.count]));
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[420px] text-sm">
        <thead><tr className="border-b border-ink-100 text-left text-xs text-ink-400"><th className="py-2 pr-4 font-medium">Date</th><th className="py-2 pr-4 font-medium">Created</th><th className="py-2 font-medium">Completed</th></tr></thead>
        <tbody>{dates.map((date) => (
          <tr key={date} className="border-b border-ink-50"><td className="py-1.5 pr-4 text-ink-600">{date}</td><td className="py-1.5 pr-4 font-medium text-ink-800">{cm.get(date) ?? 0}</td><td className="py-1.5 font-medium text-emerald-700">{dm.get(date) ?? 0}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function ProjectsReport() {
  const q = useQuery({ queryKey: ["report-projects"], queryFn: () => api.get<ProjectReport>("/api/reports/projects") });
  const d = q.data;
  return (
    <ReportShell q={q} isLoading={q.isLoading} isError={q.isError} error={q.error}>
      {d && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Mini label="Projects" value={d.total} />
            <Mini label="Active" value={d.byStatus.active ?? 0} tone="text-emerald-700" />
            <Mini label="Completed" value={d.byStatus.completed ?? 0} tone="text-brand-700" />
            <Mini label="Delayed" value={d.delayed} tone={d.delayed ? "text-red-600" : ""} />
          </div>
          <div className="card p-5"><h3 className="mb-3 text-sm font-semibold text-ink-950">By status</h3><Bars data={Object.entries(d.byStatus).map(([k, v]) => ({ label: titleCase(k), value: v }))} /></div>
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px]">
                <thead className="border-b border-ink-100 bg-ink-50/60"><tr><th className="th">Project</th><th className="th">Status</th><th className="th">Progress</th><th className="th">Tasks</th><th className="th">Target</th></tr></thead>
                <tbody className="divide-y divide-ink-100">
                  {d.projects.map((p) => (
                    <tr key={p.id} className="hover:bg-ink-50">
                      <td className="td"><Link className="font-medium text-ink-900 hover:text-brand-700" to={`/projects/${p.id}`}>{p.name} <span className="text-xs font-normal text-ink-400">{p.code}</span></Link></td>
                      <td className="td"><Badge tone={p.status === "active" ? "green" : p.status === "completed" ? "blue" : p.status === "on_hold" ? "amber" : "gray"}>{titleCase(p.status)}</Badge>{p.delayed && <Badge tone="red" className="ml-1.5"><AlertTriangle className="h-3 w-3" />Delayed</Badge>}</td>
                      <td className="td"><span className="flex items-center gap-2"><ProgressBar value={p.progress} className="w-28" />{p.progress}%</span></td>
                      <td className="td">{p.taskDone}/{p.taskTotal}</td>
                      <td className="td">{fmtDate(p.targetDate)}</td>
                    </tr>
                  ))}
                  {d.projects.length === 0 && <tr><td className="td" colSpan={5}>No projects visible to you.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </ReportShell>
  );
}

function EmployeesReport() {
  const q = useQuery({ queryKey: ["report-employees"], queryFn: () => api.get<EmployeeReport>("/api/reports/employees") });
  const d = q.data;
  const maxOpen = Math.max(1, ...d?.workload.map((w) => w.openTasks) ?? [1]);
  return (
    <ReportShell q={q} isLoading={q.isLoading} isError={q.isError} error={q.error}>
      {d && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Mini label="Employees" value={d.totalEmployees} />
            <Mini label="Active" value={d.byStatus.active ?? 0} tone="text-emerald-700" />
            <Mini label="Invited" value={d.byStatus.invited ?? 0} />
            <Mini label="Inactive" value={(d.byStatus.suspended ?? 0) + (d.byStatus.deactivated ?? 0)} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card p-5"><h3 className="mb-3 text-sm font-semibold text-ink-950">Department distribution</h3><Bars data={Object.entries(d.byDepartment).map(([k, v]) => ({ label: k, value: v }))} /></div>
            <div className="card p-5">
              <h3 className="mb-3 text-sm font-semibold text-ink-950">Workload (open vs completed tasks)</h3>
              <div className="space-y-2.5">
                {d.workload.slice(0, 15).map((w) => (
                  <div key={w.user.id} className="flex items-center gap-2.5 text-sm">
                    <Avatar name={w.user.fullName} size="xs" />
                    <span className="w-40 shrink-0 truncate font-medium text-ink-800" title={w.user.fullName}>{w.user.fullName}</span>
                    <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-ink-100"><span className="block h-full rounded-full bg-brand-500" style={{ width: `${Math.round((w.openTasks / maxOpen) * 100)}%` }} /></span>
                    <span className="shrink-0 text-xs text-ink-500">{w.openTasks} open · {w.completedTasks} done</span>
                  </div>
                ))}
                {d.workload.length === 0 && <p className="text-sm text-ink-400">No employees yet.</p>}
                {d.workload.length > 15 && <p className="text-xs text-ink-400">Showing top 15 by open tasks.</p>}
              </div>
            </div>
          </div>
        </div>
      )}
    </ReportShell>
  );
}

function StorageReportView() {
  const q = useQuery({ queryKey: ["report-storage"], queryFn: () => api.get<StorageReport>("/api/reports/storage") });
  const d = q.data;
  return (
    <ReportShell q={q} isLoading={q.isLoading} isError={q.isError} error={q.error}>
      {d && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Mini label="Total used" value={fileSize(d.totalBytes)} />
            <Mini label="Files" value={d.fileCount} />
            <Mini label="Avg file size" value={d.fileCount ? fileSize(Math.round(d.totalBytes / d.fileCount)) : "—"} />
          </div>
          <div className="card p-5">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink-950"><FolderOpen className="h-4 w-4 text-ink-400" />Usage by file type</h3>
            <Bars data={Object.entries(d.byMimeType).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => ({ label: k, value: v }))} max={Math.max(1, ...Object.values(d.byMimeType))} />
            <p className="mt-3 text-xs text-ink-400">Values are bytes. For department/project breakdowns and quotas, open Files → storage summary (requires storage.view).</p>
            <Link to="/files" className="mt-1 inline-block text-[13px] font-medium text-brand-700 hover:underline">Open file storage →</Link>
          </div>
          <p className="text-xs text-ink-400">Note: message counts are intentionally not used as a productivity measure.</p>
          <button className="hidden" onClick={() => toast("Report data is computed live from the database.")}>.</button>
        </div>
      )}
    </ReportShell>
  );
}

function Mini({ label, value, tone }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <div className="card p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-ink-500">{label}</p>
      <p className={`mt-1.5 text-2xl font-semibold ${tone ?? "text-ink-950"}`}>{value}</p>
    </div>
  );
}
