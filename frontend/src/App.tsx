import type { ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { ShieldCheck } from "lucide-react";
import { useAuth } from "./store/AuthContext";
import { AppLayout } from "./components/Layout";
import { EmptyState } from "./components/ui";
import LoginPage, { AcceptInvitePage, ForgotPasswordPage, ResetPasswordPage, VerifyEmailPage } from "./pages/Login";
import DashboardPage from "./pages/Dashboard";
import TasksPage from "./pages/Tasks";
import TaskDetailPage from "./pages/TaskDetail";
import ProjectsPage, { ProjectDetailPage } from "./pages/Projects";
import CalendarPage from "./pages/Calendar";
import MessagesPage from "./pages/Messages";
import FilesPage from "./pages/Files";
import KnowledgePage from "./pages/Knowledge";
import TeamPage from "./pages/Team";
import NotificationsPage from "./pages/Notifications";
import SearchPage from "./pages/Search";
import ReportsPage from "./pages/Reports";
import ProfilePage from "./pages/Profile";
import AdminPage from "./pages/Admin";

function ScreenSpinner() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-50">
      <div className="flex flex-col items-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-600 font-bold text-white">CW</div>
        <div className="skeleton h-3 w-36 rounded-full" />
      </div>
    </div>
  );
}

function Protected({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <ScreenSpinner />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <>{children}</>;
}

function AdminGuard({ children }: { children: ReactNode }) {
  const { user, hasPermission } = useAuth();
  const allowed = ["super_admin", "admin"].includes(user?.role?.code ?? "") ||
    hasPermission("users.view", "users.create", "roles.view", "roles.manage", "departments.manage", "audit.view", "settings.manage", "storage.manage", "reports.view", "storage.view");
  if (!allowed) {
    return <EmptyState icon={<ShieldCheck className="h-6 w-6" />} title="Admin access required" description="Your role doesn't include administrative permissions." />;
  }
  return <>{children}</>;
}

export default function App() {
  const { user, loading } = useAuth();
  return (
    <Routes>
      <Route path="/login" element={user && !loading ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/accept-invite" element={<AcceptInvitePage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />

      <Route element={<Protected><AppLayout /></Protected>}>
        <Route index element={<DashboardPage />} />
        <Route path="/my-tasks" element={<TasksPage defaultScope="my" />} />
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="/tasks/:id" element={<TaskDetailPage />} />
        <Route path="/projects" element={<ProjectsPage />} />
        <Route path="/projects/:id" element={<ProjectDetailPage />} />
        <Route path="/calendar" element={<CalendarPage />} />
        <Route path="/messages" element={<MessagesPage />} />
        <Route path="/channels" element={<Navigate to="/messages?tab=channels" replace />} />
        <Route path="/files" element={<FilesPage />} />
        <Route path="/knowledge" element={<KnowledgePage />} />
        <Route path="/team" element={<TeamPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/admin" element={<AdminGuard><AdminPage /></AdminGuard>} />
        <Route path="*" element={<EmptyState title="Page not found" description="This page doesn't exist in your workspace." />} />
      </Route>
    </Routes>
  );
}
