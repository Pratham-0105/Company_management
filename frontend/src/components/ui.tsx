import { forwardRef, useCallback, useEffect, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import { AlertTriangle, CheckCircle2, Loader2, X, XCircle } from "lucide-react";
import { resolveUrl } from "../lib/api";
import { avatarColor, cn, initials } from "../lib/utils";

// ---------------- Toast ----------------
interface Toast { id: number; kind: "success" | "error" | "info"; message: string }
let toastSeq = 0;
const toastListeners = new Set<(t: Toast) => void>();
export function toast(message: string, kind: Toast["kind"] = "success") {
  const t: Toast = { id: ++toastSeq, kind, message };
  toastListeners.forEach((fn) => fn(t));
}
export function Toaster() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  useEffect(() => {
    const fn = (t: Toast) => {
      setToasts((prev) => [...prev.slice(-3), t]);
      setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== t.id)), 4200);
    };
    toastListeners.add(fn);
    return () => { toastListeners.delete(fn); };
  }, []);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[min(92vw,360px)] flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} className="animate-fadeUp pointer-events-auto flex items-start gap-2.5 rounded-xl border border-ink-200 bg-white px-4 py-3 shadow-panel">
          {t.kind === "success" && <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />}
          {t.kind === "error" && <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />}
          {t.kind === "info" && <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />}
          <p className="flex-1 text-sm text-ink-800">{t.message}</p>
          <button className="text-ink-400 hover:text-ink-700" onClick={() => setToasts((p) => p.filter((x) => x.id !== t.id))} aria-label="Dismiss"><X className="h-4 w-4" /></button>
        </div>
      ))}
    </div>
  );
}

// ---------------- Button ----------------
type BtnVariant = "primary" | "secondary" | "ghost" | "danger" | "dangerGhost";
interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> { variant?: BtnVariant; size?: "sm" | "md" | "icon"; loading?: boolean }
export const Button = forwardRef<HTMLButtonElement, BtnProps>(function Button({ variant = "primary", size = "md", loading, className, children, disabled, ...rest }, ref) {
  const variants: Record<BtnVariant, string> = {
    primary: "bg-brand-600 text-white hover:bg-brand-700 disabled:bg-ink-300",
    secondary: "border border-ink-200 bg-white text-ink-800 hover:bg-ink-50 disabled:text-ink-300",
    ghost: "text-ink-600 hover:bg-ink-100 disabled:text-ink-300",
    danger: "bg-red-600 text-white hover:bg-red-700 disabled:bg-red-300",
    dangerGhost: "text-red-600 hover:bg-red-50",
  };
  const sizes = {
    sm: "h-8 px-3 text-[13px] gap-1.5",
    md: "h-9 px-4 text-sm gap-2",
    icon: "h-9 w-9",
  };
  return (
    <button ref={ref} disabled={disabled || loading} className={cn("inline-flex items-center justify-center rounded-lg font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 disabled:cursor-not-allowed", variants[variant], sizes[size], className)} {...rest}>
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
});

// ---------------- Form controls ----------------
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cn("input", className)} {...rest} />;
});
interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> { invalid?: boolean }
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select({ className, children, ...rest }, ref) {
  return <select ref={ref} className={cn("input pr-8", className)} {...rest}>{children}</select>;
});
export function Field({ label, error, children, hint }: { label: string; error?: string; children: ReactNode; hint?: string }) {
  return (
    <div>
      <label className="label">{label}</label>
      {children}
      {error ? <p className="mt-1 text-xs text-red-600">{error}</p> : hint ? <p className="mt-1 text-xs text-ink-400">{hint}</p> : null}
    </div>
  );
}
export const Textarea = forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cn("input resize-y", className)} {...rest} />;
});

// ---------------- Avatar / Badge ----------------
export function Avatar({ name, avatarUrl, size = "md", className }: { name: string; avatarUrl?: string | null; size?: "xs" | "sm" | "md" | "lg"; className?: string }) {
  const sizes = { xs: "h-6 w-6 text-[10px]", sm: "h-8 w-8 text-xs", md: "h-10 w-10 text-sm", lg: "h-14 w-14 text-lg" };
  const [broken, setBroken] = useState(false);
  if (avatarUrl && !broken) {
    return <img src={resolveUrl(avatarUrl)} alt={name} onError={() => setBroken(true)} className={cn("shrink-0 rounded-full object-cover", sizes[size], className)} />;
  }
  return (
    <div className={cn("flex shrink-0 items-center justify-center rounded-full font-semibold text-white", sizes[size], avatarColor(name), className)} aria-label={name} title={name}>
      {initials(name)}
    </div>
  );
}
export function Badge({ children, tone = "gray", className }: { children: ReactNode; tone?: string; className?: string }) {
  const tones: Record<string, string> = {
    gray: "bg-ink-100 text-ink-600", blue: "bg-brand-100 text-brand-700", green: "bg-emerald-100 text-emerald-700",
    red: "bg-red-100 text-red-700", amber: "bg-amber-100 text-amber-800", orange: "bg-orange-100 text-orange-700",
    violet: "bg-violet-100 text-violet-700",
  };
  return <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold", tones[tone] ?? tones.gray, className)}>{children}</span>;
}

// ---------------- Layout helpers ----------------
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink-950 sm:text-2xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
export function StatCard({ label, value, sub, icon }: { label: string; value: ReactNode; sub?: string; icon?: ReactNode }) {
  return (
    <div className="card p-4">
      <div className="flex items-start justify-between">
        <p className="text-xs font-medium uppercase tracking-wide text-ink-500">{label}</p>
        {icon && <span className="text-ink-400">{icon}</span>}
      </div>
      <p className="mt-2 text-2xl font-semibold text-ink-950">{value}</p>
      {sub && <p className="mt-1 text-xs text-ink-500">{sub}</p>}
    </div>
  );
}
export function EmptyState({ icon, title, description, action }: { icon?: ReactNode; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      {icon && <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-ink-100 text-ink-400">{icon}</div>}
      <p className="font-medium text-ink-800">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-ink-500">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("skeleton rounded-lg", className)} />;
}
export function LoadingRows({ rows = 5 }: { rows?: number }) {
  return <div className="space-y-3">{Array.from({ length: rows }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}</div>;
}
export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn("h-5 w-5 animate-spin text-ink-400", className)} />;
}
export function ProgressBar({ value, className }: { value: number; className?: string }) {
  return (
    <div className={cn("h-2 w-full overflow-hidden rounded-full bg-ink-100", className)}>
      <div className="h-full rounded-full bg-brand-500 transition-all" style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  );
}

// ---------------- Modal / Confirm ----------------
export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = ""; };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-ink-950/50" onClick={onClose} />
      <div className={cn("animate-fadeUp relative max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-white shadow-xl sm:rounded-2xl", wide ? "max-w-3xl" : "max-w-lg")}>
        <div className="sticky top-0 flex items-center justify-between border-b border-ink-100 bg-white px-5 py-4">
          <h2 className="text-base font-semibold text-ink-950">{title}</h2>
          <button onClick={onClose} className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        <div className="px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

export function ConfirmDialog({ open, title, message, confirmLabel = "Delete", loading, onConfirm, onCancel }: {
  open: boolean; title: string; message: string; confirmLabel?: string; loading?: boolean;
  onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <Modal open={open} onClose={onCancel} title={title}>
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-600"><AlertTriangle className="h-5 w-5" /></div>
        <p className="text-sm leading-relaxed text-ink-600">{message}</p>
      </div>
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel} disabled={loading}>Cancel</Button>
        <Button variant="danger" onClick={onConfirm} loading={loading}>{confirmLabel}</Button>
      </div>
    </Modal>
  );
}

// Hook: imperative confirm via state in pages — convenience wrapper component state is handled by callers.
export function useConfirm() {
  const [state, setState] = useState<{ title: string; message: string; confirmLabel?: string; resolve: (v: boolean) => void } | null>(null);
  const confirm = useCallback((title: string, message: string, confirmLabel?: string) => {
    return new Promise<boolean>((resolve) => setState({ title, message, confirmLabel, resolve }));
  }, []);
  const dialog = state ? (
    <ConfirmDialog
      open
      title={state.title}
      message={state.message}
      confirmLabel={state.confirmLabel}
      onConfirm={() => { state.resolve(true); setState(null); }}
      onCancel={() => { state.resolve(false); setState(null); }}
    />
  ) : null;
  return { confirm, dialog };
}

// ---------------- Tabs ----------------
export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: string; badge?: number }[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex gap-1 overflow-x-auto border-b border-ink-200">
      {tabs.map((t) => (
        <button key={t.id} onClick={() => onChange(t.id)}
          className={cn("flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors",
            value === t.id ? "border-brand-600 text-brand-700" : "border-transparent text-ink-500 hover:text-ink-800")}>
          {t.label}
          {t.badge !== undefined && t.badge > 0 && <Badge tone="red">{t.badge}</Badge>}
        </button>
      ))}
    </div>
  );
}
