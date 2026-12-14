import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Building2, CalendarDays, Mail, MapPin, Search, UserRound } from "lucide-react";
import { api } from "../lib/api";
import { useDepartments, useEmployees, deptName } from "../lib/hooks";
import { useAuth } from "../store/AuthContext";
import type { CurrentUser, EmployeeItem, Paged } from "../lib/types";
import { errMessage, fmtDate, titleCase } from "../lib/utils";
import { Avatar, Badge, Button, EmptyState, LoadingRows, Modal, PageHeader, Select, toast } from "../components/ui";

const STATUSES = ["active", "invited", "suspended", "deactivated", "archived"];

export default function TeamPage() {
  const { hasPermission } = useAuth();
  const [search, setSearch] = useState("");
  const [dept, setDept] = useState("");
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<EmployeeItem | null>(null);
  const departments = useDepartments();
  const qs = new URLSearchParams({ limit: "100" });
  if (search.trim()) qs.set("search", search.trim());
  if (dept) qs.set("department", dept);
  if (status) qs.set("status", status);
  const q = useQuery({
    queryKey: ["employees", search, dept, status],
    queryFn: () => api.get<Paged<EmployeeItem>>(`/api/employees?${qs}`),
  });
  const employees = q.data?.items ?? [];
  const fullView = hasPermission("users.view");

  return (
    <div>
      <PageHeader title="Team" subtitle={fullView ? "Everyone in the company, with roles and contact details." : "Company directory. Ask an admin for full employee details."} />
      <div className="mb-4 flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, skill or email…" className="input pl-9" />
        </div>
        <Select value={dept} onChange={(e) => setDept(e.target.value)} className="sm:w-52">
          <option value="">All departments</option>
          {(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </Select>
        {fullView && (
          <Select value={status} onChange={(e) => setStatus(e.target.value)} className="sm:w-44">
            <option value="">All statuses</option>
            {STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
          </Select>
        )}
      </div>

      {q.isLoading ? <LoadingRows rows={6} /> : q.isError ? (
        <EmptyState title="Couldn't load the team" description={errMessage(q.error)} action={<Button onClick={() => q.refetch()}>Retry</Button>} />
      ) : employees.length === 0 ? (
        <div className="card"><EmptyState icon={<UserRound className="h-6 w-6" />} title="No employees found" description="Try a different search or filter." /></div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {employees.map((e) => (
            <button key={e.id} onClick={() => setSelected(e)} className="card p-4 text-left transition-shadow hover:shadow-md">
              <div className="flex items-center gap-3">
                <Avatar name={e.fullName} avatarUrl={e.avatarUrl} size="md" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-ink-950">{e.fullName}</p>
                  <p className="truncate text-[13px] text-ink-500">{e.profile?.designation || "—"}</p>
                </div>
                <Badge tone={e.status === "active" ? "green" : e.status === "invited" ? "amber" : e.status === "suspended" ? "red" : "gray"}>{titleCase(e.status)}</Badge>
              </div>
              <div className="mt-3 space-y-1 text-[13px] text-ink-500">
                <p className="flex items-center gap-1.5 truncate"><Mail className="h-3.5 w-3.5 shrink-0" />{e.email}</p>
                <p className="flex items-center gap-1.5 truncate"><Building2 className="h-3.5 w-3.5 shrink-0" />{deptName(typeof e.profile?.department === "string" || (e.profile?.department && typeof e.profile.department === "object") ? e.profile.department as any : null, departments.data)}</p>
                {e.role && <p className="truncate">Role: <span className="font-medium text-ink-700">{e.role.name}</span></p>}
              </div>
            </button>
          ))}
        </div>
      )}

      {selected && <EmployeeDetailModal employee={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}

function EmployeeDetailModal({ employee, onClose }: { employee: EmployeeItem; onClose: () => void }) {
  const departments = useDepartments();
  const [full, setFull] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(false);
  const open = async () => {
    setLoading(true);
    try {
      const d = await api.get<{ user: CurrentUser }>(`/api/employees/${employee.id}`);
      setFull(d.user);
    } catch (e) { toast(errMessage(e), "error"); } finally { setLoading(false); }
  };
  const user = full ?? employee;
  const managerName = full?.profile?.manager && typeof full.profile.manager === "object" ? (full.profile.manager.fullName ?? full.profile.manager.email ?? "") : "";
  return (
    <Modal open onClose={onClose} title="Employee profile">
      <div className="flex items-start gap-4">
        <Avatar name={user.fullName} avatarUrl={user.avatarUrl} size="lg" />
        <div className="min-w-0 flex-1">
          <h3 className="text-lg font-semibold text-ink-950">{user.fullName}</h3>
          <p className="text-sm text-ink-500">{user.profile?.designation || "—"}{user.role ? ` · ${user.role.name}` : ""}</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Badge tone={user.status === "active" ? "green" : "gray"}>{titleCase(user.status)}</Badge>
            {user.profile?.employeeCode && <Badge tone="gray">{user.profile.employeeCode}</Badge>}
          </div>
        </div>
      </div>
      {!full && !loading && (
        <Button variant="secondary" size="sm" className="mt-4" onClick={() => void open()}>Load full profile</Button>
      )}
      {loading && <p className="mt-4 text-sm text-ink-400">Loading…</p>}
      {full && (
        <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          <div><dt className="text-xs font-medium text-ink-400">Email</dt><dd className="mt-0.5 break-all text-ink-800">{user.email}</dd></div>
          <div><dt className="text-xs font-medium text-ink-400">Department</dt><dd className="mt-0.5 text-ink-800">{deptName(typeof user.profile?.department === "string" || (user.profile?.department && typeof user.profile.department === "object") ? user.profile!.department as any : null, departments.data)}</dd></div>
          <div><dt className="text-xs font-medium text-ink-400">Designation</dt><dd className="mt-0.5 text-ink-800">{user.profile?.designation || "—"}</dd></div>
          <div><dt className="text-xs font-medium text-ink-400">Role (permissions)</dt><dd className="mt-0.5 text-ink-800">{user.role?.name ?? "—"}</dd></div>
          <div><dt className="text-xs font-medium text-ink-400">Reports to</dt><dd className="mt-0.5 text-ink-800">{managerName || "—"}</dd></div>
          <div><dt className="text-xs font-medium text-ink-400">Phone</dt><dd className="mt-0.5 text-ink-800">{user.profile?.phone || "—"}</dd></div>
          <div className="flex items-center gap-1.5"><CalendarDays className="h-4 w-4 text-ink-400" /><span className="text-xs text-ink-400">Joined</span><span className="text-ink-800">{fmtDate(user.profile?.joiningDate)}</span></div>
          <div className="flex items-center gap-1.5"><MapPin className="h-4 w-4 text-ink-400" /><span className="text-xs text-ink-400">Timezone</span><span className="text-ink-800">{user.profile?.timezone || "—"}</span></div>
        </dl>
      )}
      {full?.profile?.skills && full.profile.skills.length > 0 && (
        <div className="mt-4">
          <p className="text-xs font-medium text-ink-400">Skills</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">{full.profile.skills.map((s) => <Badge key={s} tone="blue">{s}</Badge>)}</div>
        </div>
      )}
      {full?.profile?.bio && <p className="mt-4 whitespace-pre-wrap rounded-xl bg-ink-50 px-4 py-3 text-sm leading-relaxed text-ink-700">{full.profile.bio}</p>}
    </Modal>
  );
}
