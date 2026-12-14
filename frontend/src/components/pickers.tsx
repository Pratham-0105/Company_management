import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, FileText, Paperclip, Search, X } from "lucide-react";
import { api } from "../lib/api";
import { useEmployees } from "../lib/hooks";
import type { EmployeeItem, FileItem, UserSummary } from "../lib/types";
import { cn, fileSize } from "../lib/utils";
import { Avatar, Button, Modal, Spinner } from "./ui";

const empLabel = (e: EmployeeItem) => e.fullName || e.email;

/** Single-user select (searchable). Value = user id or "". */
export function UserSelect({ value, onChange, placeholder = "Select employee", excludeId, allowEmpty = true }: {
  value: string; onChange: (id: string) => void; placeholder?: string; excludeId?: string; allowEmpty?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const { data, isFetching } = useEmployees(query, 30);
  const employees = (data?.items ?? []).filter((e) => e.id !== excludeId);
  const selected = employees.find((e) => e.id === value);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen((v) => !v)} className="input flex items-center justify-between gap-2 text-left">
        <span className={cn("flex min-w-0 items-center gap-2", !selected && "text-ink-400")}>
          {selected ? (<><Avatar name={empLabel(selected)} avatarUrl={selected.avatarUrl} size="xs" /><span className="truncate">{empLabel(selected)}</span></>) : placeholder}
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-ink-400" />
      </button>
      {open && (
        <div className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-xl border border-ink-200 bg-white shadow-xl">
          <div className="relative border-b border-ink-100">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people…" className="w-full py-2.5 pl-9 pr-3 text-sm outline-none" />
          </div>
          <div className="max-h-56 overflow-y-auto py-1">
            {allowEmpty && <button type="button" className="w-full px-3 py-2 text-left text-sm text-ink-500 hover:bg-ink-50" onClick={() => { onChange(""); setOpen(false); }}>— None —</button>}
            {isFetching && <div className="flex justify-center py-3"><Spinner /></div>}
            {!isFetching && employees.map((e) => (
              <button key={e.id} type="button" onClick={() => { onChange(e.id); setOpen(false); setQuery(""); }} className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-ink-50">
                <Avatar name={empLabel(e)} avatarUrl={e.avatarUrl} size="xs" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-ink-900">{empLabel(e)}</span>
                  <span className="block truncate text-xs text-ink-400">{e.email}{e.profile?.designation ? ` · ${e.profile.designation}` : ""}</span>
                </span>
                {e.id === value && <Check className="h-4 w-4 text-brand-600" />}
              </button>
            ))}
            {!isFetching && employees.length === 0 && <p className="px-3 py-4 text-center text-sm text-ink-400">No people found.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

/** Multi-user picker with chips. Value = user ids. */
export function UserMultiPicker({ value, onChange, placeholder = "Add people…", excludeIds = [] }: {
  value: string[]; onChange: (ids: string[]) => void; placeholder?: string; excludeIds?: string[];
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const { data } = useEmployees(query, 30);
  const employees = (data?.items ?? []).filter((e) => !excludeIds.includes(e.id));
  const all = useEmployees("", 100);
  const byId = new Map((all.data?.items ?? []).map((e) => [e.id, e]));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  return (
    <div ref={ref}>
      {value.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {value.map((id) => {
            const e = byId.get(id);
            return (
              <span key={id} className="inline-flex items-center gap-1.5 rounded-full bg-ink-100 py-1 pl-1.5 pr-2 text-xs font-medium text-ink-700">
                <Avatar name={e ? empLabel(e) : "?"} avatarUrl={e?.avatarUrl} size="xs" />
                {e ? empLabel(e) : id.slice(0, 8)}
                <button type="button" onClick={() => toggle(id)} className="text-ink-400 hover:text-ink-700" aria-label="Remove"><X className="h-3.5 w-3.5" /></button>
              </span>
            );
          })}
        </div>
      )}
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
        <input value={query} onChange={(e) => { setQuery(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
          placeholder={placeholder} className="input pl-9" />
        {open && employees.length > 0 && (
          <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-52 overflow-y-auto rounded-xl border border-ink-200 bg-white py-1 shadow-xl">
            {employees.map((e) => (
              <button key={e.id} type="button" onClick={() => toggle(e.id)} className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-ink-50">
                <Avatar name={empLabel(e)} avatarUrl={e.avatarUrl} size="xs" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-ink-900">{empLabel(e)}</span>
                  <span className="block truncate text-xs text-ink-400">{e.email}</span>
                </span>
                {value.includes(e.id) && <Check className="h-4 w-4 text-brand-600" />}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function summaryLabel(u: UserSummary | null | undefined): string {
  return u?.fullName || u?.email || "Unknown";
}

/** Modal to attach existing company files (by search). */
export function FileAttachPicker({ open, onClose, selected, onToggle }: {
  open: boolean; onClose: () => void; selected: string[]; onToggle: (id: string) => void;
}) {
  const [q, setQ] = useState("");
  const files = useQuery({
    queryKey: ["attachable-files", q],
    queryFn: () => api.get<FileItem[]>(`/api/files?limit=50${q ? `&search=${encodeURIComponent(q)}` : ""}`),
    enabled: open,
  });
  return (
    <Modal open={open} onClose={onClose} title="Attach company files">
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search files you can access…" className="input pl-9" autoFocus />
      </div>
      <div className="max-h-72 space-y-1 overflow-y-auto">
        {files.isLoading && <div className="flex justify-center py-6"><Spinner /></div>}
        {(files.data ?? []).map((f) => (
          <button key={f.id} onClick={() => onToggle(f.id)} className={cn("flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-ink-50", selected.includes(f.id) && "bg-brand-50")}>
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-ink-100 text-ink-500"><FileText className="h-4 w-4" /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-ink-900">{f.name}</span>
              <span className="block text-xs text-ink-400">{fileSize(f.size)} · {summaryLabel(f.uploadedBy)}</span>
            </span>
            {selected.includes(f.id) && <Check className="h-4 w-4 text-brand-600" />}
          </button>
        ))}
        {!files.isLoading && (files.data ?? []).length === 0 && <p className="py-8 text-center text-sm text-ink-400">No accessible files found. Upload files first from the Files page.</p>}
      </div>
      <div className="mt-4 flex justify-end">
        <Button onClick={onClose}>Done{selected.length ? ` (${selected.length} selected)` : ""}</Button>
      </div>
    </Modal>
  );
}

export function AttachButton({ onClick, count }: { onClick: () => void; count?: number }) {
  return (
    <button type="button" onClick={onClick} className="relative rounded-lg p-2 text-ink-500 hover:bg-ink-100 hover:text-ink-700" title="Attach company file">
      <Paperclip className="h-5 w-5" />
      {!!count && <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-600 px-1 text-[10px] font-bold text-white">{count}</span>}
    </button>
  );
}
