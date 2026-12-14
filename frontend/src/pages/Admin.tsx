import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { ShieldCheck } from "lucide-react";
import { useAuth } from "../store/AuthContext";
import { EmptyState, PageHeader, Tabs } from "../components/ui";
import AdminEmployees from "./admin/AdminEmployees";
import AdminOrg from "./admin/AdminOrg";
import AdminRoles from "./admin/AdminRoles";
import { AdminAudit, AdminOverview, AdminSettings, AdminStorage } from "./admin/AdminSystem";

export default function AdminPage() {
  const { hasPermission, user } = useAuth();
  const [params, setParams] = useSearchParams();
  const isSuperOrAdmin = ["super_admin", "admin"].includes(user?.role?.code ?? "");

  const tabs = useMemo(() => {
    const list: { id: string; label: string }[] = [];
    if (hasPermission("users.view", "reports.view", "audit.view")) list.push({ id: "overview", label: "Overview" });
    if (hasPermission("users.view", "users.create", "users.invite")) list.push({ id: "employees", label: "Employees" });
    if (hasPermission("departments.view", "departments.manage", "teams.manage", "designations.manage")) list.push({ id: "organization", label: "Organization" });
    if (hasPermission("roles.view", "roles.manage")) list.push({ id: "roles", label: "Roles & Permissions" });
    if (hasPermission("storage.view", "storage.manage")) list.push({ id: "storage", label: "Storage" });
    if (hasPermission("audit.view")) list.push({ id: "audit", label: "Audit Logs" });
    if (hasPermission("settings.manage")) list.push({ id: "settings", label: "Settings & Integrations" });
    void isSuperOrAdmin;
    return list;
  }, [hasPermission, isSuperOrAdmin]);

  const requested = params.get("tab") ?? "";
  const active = tabs.some((t) => t.id === requested) ? requested : tabs[0]?.id ?? "overview";
  const setTab = (t: string) => { const p = new URLSearchParams(params); p.set("tab", t); setParams(p); };

  if (tabs.length === 0) {
    return (
      <EmptyState icon={<ShieldCheck className="h-6 w-6" />} title="No admin access"
        description="Your role doesn't include administrative permissions. Ask a Super Admin if you need access." />
    );
  }

  return (
    <div>
      <PageHeader title="Admin Panel" subtitle="Employees, organization, roles, storage, security and company settings." />
      <Tabs value={active} onChange={setTab} tabs={tabs} />
      <div className="mt-4">
        {active === "overview" && <AdminOverview />}
        {active === "employees" && <AdminEmployees />}
        {active === "organization" && <AdminOrg />}
        {active === "roles" && <AdminRoles />}
        {active === "storage" && <AdminStorage />}
        {active === "audit" && <AdminAudit />}
        {active === "settings" && <AdminSettings />}
      </div>
    </div>
  );
}
