import { useEffect, useState } from "react";

export const cn = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?";
}
const AVATAR_COLORS = ["bg-blue-600", "bg-emerald-600", "bg-amber-600", "bg-rose-600", "bg-violet-600", "bg-teal-600", "bg-indigo-600", "bg-cyan-700"];
export function avatarColor(seed: string): string {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function fmtDate(v: string | null | undefined): string {
  if (!v) return "—";
  const d = new Date(v);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
export function fmtDateTime(v: string | null | undefined): string {
  if (!v) return "—";
  const d = new Date(v);
  return d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}
export function fmtTime(v: string | null | undefined): string {
  if (!v) return "";
  return new Date(v).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
export function timeAgo(v: string | null | undefined): string {
  if (!v) return "";
  const seconds = Math.floor((Date.now() - new Date(v).getTime()) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 86400 * 7) return `${Math.floor(seconds / 86400)}d ago`;
  return fmtDate(v);
}
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
export function isOverdue(due: string | null, status: string): boolean {
  return !!due && new Date(due) < new Date() && !["completed", "cancelled"].includes(status);
}
export function toInputDate(v: string | null | undefined): string {
  if (!v) return "";
  return new Date(v).toISOString().slice(0, 10);
}
export function useDebouncedValue<T>(value: T, delay = 350): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}
export function priorityTone(priority: string): string {
  switch (priority) {
    case "urgent": return "bg-red-100 text-red-700";
    case "high": return "bg-orange-100 text-orange-700";
    case "medium": return "bg-amber-100 text-amber-800";
    default: return "bg-ink-100 text-ink-600";
  }
}
export function statusTone(status: string): string {
  switch (status) {
    case "completed": case "active": return "bg-emerald-100 text-emerald-700";
    case "in_progress": case "in_review": return "bg-brand-100 text-brand-700";
    case "blocked": case "overdue": return "bg-red-100 text-red-700";
    case "on_hold": case "planning": return "bg-amber-100 text-amber-800";
    case "cancelled": case "archived": return "bg-ink-100 text-ink-500";
    default: return "bg-ink-100 text-ink-600";
  }
}
export const titleCase = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
export function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong";
}
