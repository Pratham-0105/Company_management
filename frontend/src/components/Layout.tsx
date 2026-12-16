import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell, Building2, CalendarDays, CheckCheck, ChevronDown, FileText, FolderOpen, Hash, LayoutDashboard, ListChecks,
  LogOut, Menu, MessageSquare, PieChart, Search, Settings, ShieldCheck, Users, UserRound, X, FolderKanban,
} from "lucide-react";
import { api, IS_DESKTOP } from "../lib/api";
import { getSocket } from "../lib/socket";
import type { ConversationItem, NotificationItem, Paged } from "../lib/types";
import { useAuth } from "../store/AuthContext";
import { cn, timeAgo } from "../lib/utils";
import { Avatar, Badge, Button, Spinner } from "./ui";

function notificationLink(n: NotificationItem): string {
  switch (n.entityType) {
    case "task": return `/tasks/${n.entityId}`;
    case "project": return `/projects/${n.entityId}`;
    case "conversation": return `/messages?conversation=${n.entityId}`;
    case "channel": return `/messages?channel=${n.entityId}`;
    case "file": case "folder": return `/files?highlight=${n.entityId}`;
    case "announcement": return "/knowledge?tab=announcements";
    case "user": return "/team";
    default: return "/notifications";
  }
}

function useBranding() {
  return useQuery({ queryKey: ["public-settings"], queryFn: () => api.get<{ companyName: string; logoUrl: string }>("/api/settings/public"), staleTime: 5 * 60_000 });
}

export function AppLayout() {
  const { user, logout, hasPermission } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const branding = useBranding();
  const notifRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  const notifications = useQuery({
    queryKey: ["notifications"],
    queryFn: () => api.get<Paged<NotificationItem>>("/api/notifications?limit=15"),
    enabled: !!user,
    refetchInterval: 60_000,
  });
  const unread = notifications.data?.unreadCount ?? 0;

  const conversations = useQuery({
    queryKey: ["conversations"],
    queryFn: () => api.get<ConversationItem[]>("/api/conversations"),
    enabled: !!user && hasPermission("messages.send"),
    refetchInterval: 60_000,
  });
  const unreadMessages = (conversations.data ?? []).reduce((s, c) => s + c.unreadCount, 0);

  useEffect(() => { setMobileOpen(false); }, [location.pathname, location.search]);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setNotifOpen(false);
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) setProfileOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  useEffect(() => {
    if (!user) return;
    const socket = getSocket();
    const onNotif = () => {
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    };
    const onTask = () => {
      queryClient.invalidateQueries({ queryKey: ["tasks"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    };
    const onMessage = (_payload?: unknown, ack?: unknown) => {
      // Ack delivery-receipt requests (server emitWithAck to this user's room):
      // acking means this device actually received the message.
      if (typeof ack === "function") (ack as (v: unknown) => void)({ ok: true });
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
      queryClient.invalidateQueries({ queryKey: ["channels"] });
    };
    socket.on("notification:new", onNotif);
    socket.on("task:updated", onTask);
    socket.on("task:assigned", onTask);
    socket.on("message:new", onMessage);
    socket.on("message:read", onMessage);
    socket.on("message:delivered", onMessage);
    return () => {
      socket.off("notification:new", onNotif);
      socket.off("task:updated", onTask);
      socket.off("task:assigned", onTask);
      socket.off("message:new", onMessage);
      socket.off("message:read", onMessage);
      socket.off("message:delivered", onMessage);
    };
  }, [user?.id, queryClient]); // eslint-disable-line react-hooks/exhaustive-deps

  const markRead = async (n: NotificationItem) => {
    try { await api.patch(`/api/notifications/${n.id}/read`); } catch { /* optimistic UI refresh below */ }
    queryClient.invalidateQueries({ queryKey: ["notifications"] });
    navigate(notificationLink(n));
    setNotifOpen(false);
  };
  const markAllRead = async () => {
    try { await api.post("/api/notifications/read-all"); } catch { /* ignore */ }
    queryClient.invalidateQueries({ queryKey: ["notifications"] });
  };

  const isAdminArea = hasPermission("users.view", "users.create", "roles.manage", "roles.view", "departments.manage", "audit.view", "settings.manage", "storage.manage") ||
    ["super_admin", "admin"].includes(user?.role?.code ?? "");
  const navItem = ({ isActive }: { isActive: boolean }) =>
    cn("flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
      isActive ? "bg-white/10 text-white" : "text-ink-300 hover:bg-white/5 hover:text-white");

  const sidebarContent = (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2.5 px-4 pb-5 pt-5">
        {branding.data?.logoUrl ? (
          <img src={branding.data.logoUrl} alt="" className="h-9 w-9 rounded-lg object-contain" />
        ) : (
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-sm font-bold text-white">CW</div>
        )}
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-white">{branding.data?.companyName ?? "Company Workspace"}</p>
          <p className="truncate text-[11px] text-ink-400">{user?.role?.name ?? "Employee"}</p>
        </div>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-4">
        <NavLink to="/" end className={navItem}><LayoutDashboard className="h-[18px] w-[18px]" />Dashboard</NavLink>
        {hasPermission("tasks.view") && <NavLink to="/my-tasks" className={navItem}><ListChecks className="h-[18px] w-[18px]" />My Tasks</NavLink>}
        {hasPermission("projects.view") && <NavLink to="/projects" className={navItem}><FolderKanban className="h-[18px] w-[18px]" />Projects</NavLink>}
        {hasPermission("meetings.view") && <NavLink to="/calendar" className={navItem}><CalendarDays className="h-[18px] w-[18px]" />Calendar</NavLink>}
        {hasPermission("messages.send") && (
          <>
            <NavLink to="/messages" className={navItem}>
              <MessageSquare className="h-[18px] w-[18px]" />Messages
              {unreadMessages > 0 && <span className="ml-auto rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-bold text-white">{unreadMessages}</span>}
            </NavLink>
            <NavLink to="/messages?tab=channels" className={navItem}><Hash className="h-[18px] w-[18px]" />Channels</NavLink>
          </>
        )}
        {hasPermission("files.view") && <NavLink to="/files" className={navItem}><FolderOpen className="h-[18px] w-[18px]" />Files</NavLink>}
        {hasPermission("knowledge.view") && <NavLink to="/knowledge" className={navItem}><FileText className="h-[18px] w-[18px]" />Knowledge Base</NavLink>}
        <NavLink to="/team" className={navItem}><Users className="h-[18px] w-[18px]" />Team</NavLink>
        {hasPermission("reports.view") && <NavLink to="/reports" className={navItem}><PieChart className="h-[18px] w-[18px]" />Reports</NavLink>}
        {isAdminArea && (
          <div className="pt-4">
            <p className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-500">Administration</p>
            <NavLink to="/admin" className={navItem}><ShieldCheck className="h-[18px] w-[18px]" />Admin Panel</NavLink>
          </div>
        )}
      </nav>

      <div className="border-t border-white/10 p-3">
        <button onClick={() => navigate("/profile")} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-white/5">
          <Avatar name={user?.fullName ?? ""} avatarUrl={user?.avatarUrl} size="sm" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-white">{user?.fullName}</span>
            <span className="block truncate text-xs text-ink-400">{user?.email}</span>
          </span>
        </button>
        <button onClick={() => void logout()} className="mt-1 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-ink-300 hover:bg-white/5 hover:text-white">
          <LogOut className="h-4 w-4" />Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen">
      {/* Desktop sidebar */}
      <aside className={cn("sticky top-0 hidden h-screen shrink-0 bg-ink-950 md:block", IS_DESKTOP ? "w-64 lg:block" : "w-60 xl:w-64")}>{sidebarContent}</aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-[80] lg:hidden">
          <div className="absolute inset-0 bg-ink-950/60" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 bg-ink-950">
            <button className="absolute right-3 top-4 text-ink-300 hover:text-white" onClick={() => setMobileOpen(false)} aria-label="Close menu"><X className="h-5 w-5" /></button>
            {sidebarContent}
          </aside>
        </div>
      )}

      <div className={cn("flex min-w-0 flex-1 flex-col", IS_DESKTOP && "pb-16 lg:pb-0")}>
        <header className="sticky top-0 z-40 border-b border-ink-200 bg-white/90 backdrop-blur">
          <div className="flex h-16 items-center gap-3 px-4 sm:px-6">
            <button className={cn("rounded-lg p-2 text-ink-600 hover:bg-ink-100", IS_DESKTOP ? "lg:hidden" : "md:hidden")} onClick={() => setMobileOpen(true)} aria-label="Open menu"><Menu className="h-5 w-5" /></button>
            <span className={cn("flex items-center gap-2", IS_DESKTOP ? "lg:hidden" : "md:hidden")}>
              {branding.data?.logoUrl ? <img src={branding.data.logoUrl} alt="" className="h-7 w-7 rounded-lg object-contain" /> : <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-600 text-[11px] font-bold text-white">CW</span>}
              <span className="max-w-[130px] truncate text-sm font-semibold text-ink-950">{branding.data?.companyName ?? "Company Workspace"}</span>
            </span>
            <form
              className="relative hidden max-w-md flex-1 sm:block"
              onSubmit={(e) => { e.preventDefault(); if (searchText.trim()) navigate(`/search?q=${encodeURIComponent(searchText.trim())}`); }}
            >
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <input value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Search people, tasks, files, messages…"
                className="input h-10 pl-9" />
            </form>
            <div className="flex-1 sm:hidden" />
            <button className="rounded-lg p-2 text-ink-500 hover:bg-ink-100 sm:hidden" onClick={() => navigate("/search")} aria-label="Search"><Search className="h-5 w-5" /></button>

            {/* Notifications */}
            <div className="relative" ref={notifRef}>
              <button onClick={() => setNotifOpen((v) => !v)} className="relative rounded-lg p-2 text-ink-600 hover:bg-ink-100" aria-label="Notifications">
                <Bell className="h-5 w-5" />
                {unread > 0 && <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">{unread > 9 ? "9+" : unread}</span>}
              </button>
              {notifOpen && (
                <div className="absolute right-0 top-12 w-[min(92vw,380px)] overflow-hidden rounded-2xl border border-ink-200 bg-white shadow-xl">
                  <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
                    <p className="text-sm font-semibold text-ink-950">Notifications</p>
                    <div className="flex items-center gap-1">
                      {unread > 0 && <Button variant="ghost" size="sm" onClick={() => void markAllRead()}><CheckCheck className="h-4 w-4" />Mark all read</Button>}
                      <Button variant="ghost" size="sm" onClick={() => { setNotifOpen(false); navigate("/notifications"); }}>View all</Button>
                    </div>
                  </div>
                  <div className="max-h-[420px] overflow-y-auto">
                    {notifications.isLoading ? (
                      <div className="flex justify-center py-8"><Spinner /></div>
                    ) : (notifications.data?.items ?? []).length === 0 ? (
                      <p className="px-4 py-10 text-center text-sm text-ink-400">No notifications yet.</p>
                    ) : (
                      notifications.data!.items.map((n) => (
                        <button key={n.id} onClick={() => void markRead(n)} className={cn("flex w-full gap-3 px-4 py-3 text-left hover:bg-ink-50", !n.readAt && "bg-brand-50/60")}>
                          <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-brand-600")} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-ink-900">{n.title}</span>
                            {n.body && <span className="block truncate text-[13px] text-ink-500">{n.body}</span>}
                            <span className="mt-0.5 block text-[11px] text-ink-400">{timeAgo(n.createdAt)}</span>
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Profile */}
            <div className="relative" ref={profileRef}>
              <button onClick={() => setProfileOpen((v) => !v)} className="flex items-center gap-2 rounded-lg p-1.5 hover:bg-ink-100">
                <Avatar name={user?.fullName ?? ""} avatarUrl={user?.avatarUrl} size="sm" />
                <span className="hidden text-left md:block">
                  <span className="block max-w-[140px] truncate text-[13px] font-medium leading-tight text-ink-900">{user?.fullName}</span>
                  <span className="block text-[11px] leading-tight text-ink-500">{user?.profile?.designation || user?.role?.name}</span>
                </span>
                <ChevronDown className="hidden h-4 w-4 text-ink-400 md:block" />
              </button>
              {profileOpen && (
                <div className="absolute right-0 top-12 w-56 overflow-hidden rounded-2xl border border-ink-200 bg-white py-1.5 shadow-xl">
                  <div className="border-b border-ink-100 px-4 py-3">
                    <p className="truncate text-sm font-semibold text-ink-950">{user?.fullName}</p>
                    <p className="truncate text-xs text-ink-500">{user?.email}</p>
                    {user?.role && <Badge tone="blue" className="mt-1.5">{user.role.name}</Badge>}
                  </div>
                  <MenuItem icon={<UserRound className="h-4 w-4" />} label="My profile & security" onClick={() => { setProfileOpen(false); navigate("/profile"); }} />
                  <MenuItem icon={<Bell className="h-4 w-4" />} label="Notifications" onClick={() => { setProfileOpen(false); navigate("/notifications"); }} />
                  <MenuItem icon={<Settings className="h-4 w-4" />} label="Preferences" onClick={() => { setProfileOpen(false); navigate("/profile"); }} />
                  <div className="my-1 border-t border-ink-100" />
                  <MenuItem icon={<LogOut className="h-4 w-4" />} label="Sign out" onClick={() => { setProfileOpen(false); void logout(); }} />
                </div>
              )}
            </div>
          </div>
          <form className="px-4 pb-3 sm:hidden" onSubmit={(e) => { e.preventDefault(); if (searchText.trim()) navigate(`/search?q=${encodeURIComponent(searchText.trim())}`); }}>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <input value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Search workspace…" className="input h-10 pl-9" />
            </div>
          </form>
        </header>

        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 sm:px-6">
          <Outlet />
        </main>
        <footer className="px-6 pb-6 text-center text-[11px] text-ink-400">
          <Building2 className="mr-1 inline h-3 w-3" />{branding.data?.companyName ?? "Company Workspace"} · Internal use only
        </footer>
      </div>

      {/* Bottom navigation: mobile APP builds only (Tauri Android/desktop), never the web app */}
      {IS_DESKTOP && <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-ink-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" aria-label="Primary">
        <div className="flex">
          <BottomItem to="/" end icon={<LayoutDashboard className="h-5 w-5" />} label="Home" />
          <BottomItem to="/my-tasks" icon={<ListChecks className="h-5 w-5" />} label="Tasks" />
          <BottomItem to="/messages" icon={<MessageSquare className="h-5 w-5" />} label="Chat" badge={unreadMessages} />
          <BottomItem to="/calendar" icon={<CalendarDays className="h-5 w-5" />} label="Calendar" />
          <button type="button" onClick={() => setMobileOpen(true)} className="relative flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-medium text-ink-500">
            <Menu className="h-5 w-5" />More
          </button>
        </div>
      </nav>}
    </div>
  );
}

function BottomItem({ to, end, icon, label, badge }: { to: string; end?: boolean; icon: ReactNode; label: string; badge?: number }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => cn("relative flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-medium", isActive ? "text-brand-700" : "text-ink-500 hover:text-ink-800")}>
      {icon}
      {label}
      {!!badge && badge > 0 && (
        <span className="absolute right-[calc(50%-18px)] top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-bold text-white">{badge > 9 ? "9+" : badge}</span>
      )}
    </NavLink>
  );
}

function MenuItem({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-2.5 px-4 py-2 text-left text-sm text-ink-700 hover:bg-ink-50">
      <span className="text-ink-400">{icon}</span>{label}
    </button>
  );
}

export function ProtectedLayout() {
  return <AppLayout />;
}
