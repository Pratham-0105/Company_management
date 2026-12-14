import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck } from "lucide-react";
import { api } from "../lib/api";
import type { NotificationItem, Paged } from "../lib/types";
import { errMessage, timeAgo } from "../lib/utils";
import { Badge, Button, EmptyState, LoadingRows, PageHeader, toast } from "../components/ui";

export function notificationLink(n: NotificationItem): string {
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

export default function NotificationsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [limitCount, setLimitCount] = useState(50);
  const q = useQuery({
    queryKey: ["notifications-page", unreadOnly, limitCount],
    queryFn: () => api.get<Paged<NotificationItem>>(`/api/notifications?limit=${limitCount}${unreadOnly ? "&unreadOnly=true" : ""}`),
  });
  const items = q.data?.items ?? [];
  const unread = q.data?.unreadCount ?? 0;

  const open = async (n: NotificationItem) => {
    if (!n.readAt) {
      try { await api.patch(`/api/notifications/${n.id}/read`); } catch { /* ignore */ }
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.invalidateQueries({ queryKey: ["notifications-page"] });
    }
    navigate(notificationLink(n));
  };
  const markAll = async () => {
    try { await api.post("/api/notifications/read-all"); toast("All notifications marked as read."); queryClient.invalidateQueries({ queryKey: ["notifications"] }); queryClient.invalidateQueries({ queryKey: ["notifications-page"] }); }
    catch (e) { toast(errMessage(e), "error"); }
  };

  return (
    <div>
      <PageHeader title="Notifications" subtitle={unread ? `${unread} unread` : "You're all caught up."}
        actions={unread > 0 ? <Button variant="secondary" onClick={() => void markAll()}><CheckCheck className="h-4 w-4" />Mark all read</Button> : undefined} />
      <div className="mb-4 flex gap-1.5">
        <button onClick={() => setUnreadOnly(false)} className={unreadOnly ? "rounded-full border border-ink-200 bg-white px-3 py-1.5 text-[13px] font-medium text-ink-600" : "rounded-full bg-ink-900 px-3 py-1.5 text-[13px] font-medium text-white"}>All</button>
        <button onClick={() => setUnreadOnly(true)} className={unreadOnly ? "rounded-full bg-ink-900 px-3 py-1.5 text-[13px] font-medium text-white" : "rounded-full border border-ink-200 bg-white px-3 py-1.5 text-[13px] font-medium text-ink-600"}>Unread {unread > 0 && <Badge tone="red" className="ml-1">{unread}</Badge>}</button>
      </div>
      {q.isLoading ? <LoadingRows rows={6} /> : q.isError ? (
        <EmptyState title="Couldn't load notifications" description={errMessage(q.error)} action={<Button onClick={() => q.refetch()}>Retry</Button>} />
      ) : items.length === 0 ? (
        <div className="card"><EmptyState icon={<Bell className="h-6 w-6" />} title={unreadOnly ? "No unread notifications" : "No notifications yet"} description="Task assignments, mentions, shares and announcements will appear here in real time." /></div>
      ) : (
        <div className="card divide-y divide-ink-100 overflow-hidden">
          {items.map((n) => (
            <button key={n.id} onClick={() => void open(n)} className={`flex w-full items-start gap-3 px-4 py-3.5 text-left hover:bg-ink-50 ${!n.readAt ? "bg-brand-50/50" : ""}`}>
              <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${n.readAt ? "bg-transparent" : "bg-brand-600"}`} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-ink-900">{n.title}</span>
                {n.body && <span className="mt-0.5 block truncate text-[13px] text-ink-500">{n.body}</span>}
                <span className="mt-0.5 block text-[11px] text-ink-400">{timeAgo(n.createdAt)}</span>
              </span>
              <Badge tone="gray">{n.type.replace(/_/g, " ")}</Badge>
            </button>
          ))}
          {q.data && q.data.pagination.total > items.length && (
            <div className="px-4 py-3 text-center"><Button variant="secondary" size="sm" onClick={() => setLimitCount((l) => l + 50)}>Load more ({items.length} of {q.data.pagination.total})</Button></div>
          )}
        </div>
      )}
    </div>
  );
}
