import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Camera, KeyRound, Loader2, MonitorSmartphone, ShieldCheck } from "lucide-react";
import { api } from "../lib/api";
import { useDepartments, deptName } from "../lib/hooks";
import { useAuth } from "../store/AuthContext";
import { errMessage, fmtDateTime, titleCase } from "../lib/utils";
import { Avatar, Badge, Button, EmptyState, Field, Input, Select, Textarea, toast } from "../components/ui";

const TIMEZONES = ["Asia/Kolkata", "Asia/Kolkata ", "Asia/Dubai", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "UTC"];
const profileSchema = z.object({
  fullName: z.string().min(1).max(120), phone: z.string().max(40).optional(),
  skills: z.string().max(500).optional(), bio: z.string().max(2000).optional(), timezone: z.string().max(60).optional(),
});

export default function ProfilePage() {
  const { user, refreshUser, setUser } = useAuth();
  const queryClient = useQueryClient();
  const departments = useDepartments();
  const avatarRef = useRef<HTMLInputElement>(null);
  const [savingAvatar, setSavingAvatar] = useState(false);

  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<z.infer<typeof profileSchema>>({
    resolver: zodResolver(profileSchema),
    values: user ? {
      fullName: user.fullName, phone: user.profile?.phone ?? "",
      skills: (user.profile?.skills ?? []).join(", "), bio: user.profile?.bio ?? "", timezone: user.profile?.timezone ?? "Asia/Kolkata",
    } : undefined,
  });

  const sessionsQ = useQuery({ queryKey: ["sessions"], queryFn: () => api.get<{ id: string; current: boolean; ip: string; userAgent: string; createdAt: string; lastUsedAt: string; expiresAt: string }[]>("/api/auth/sessions") });
  const activityQ = useQuery({
    queryKey: ["my-activity", user?.id],
    queryFn: () => api.get<{ audit: { id: string; action: string; createdAt: string }[] }>(`/api/employees/${user!.id}/activity`),
    enabled: !!user,
  });

  const saveProfile = async (vals: z.infer<typeof profileSchema>) => {
    try {
      await api.patch(`/api/employees/${user!.id}`, {
        fullName: vals.fullName, phone: vals.phone || undefined,
        skills: (vals.skills ?? "").split(",").map((s) => s.trim()).filter(Boolean),
        bio: vals.bio ?? "", timezone: vals.timezone ?? "",
      });
      await refreshUser();
      queryClient.invalidateQueries({ queryKey: ["employees"] });
      toast("Profile updated.");
    } catch (e) { toast(errMessage(e), "error"); }
  };

  const onAvatar = async (fs: FileList | null) => {
    const f = fs?.[0];
    if (!f) return;
    setSavingAvatar(true);
    const form = new FormData();
    form.append("avatar", f);
    try {
      const d = await api.postForm<{ user: any }>("/api/employees/me/avatar", form);
      setUser(d.user);
      toast("Profile photo updated.");
    } catch (e) { toast(errMessage(e), "error"); } finally { setSavingAvatar(false); }
  };

  if (!user) return <p className="text-sm text-ink-500">Loading profile…</p>;

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold text-ink-950">My profile</h1>
        <p className="mt-1 text-sm text-ink-500">Your account, preferences and security settings.</p>
      </div>

      <section className="card p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-4">
          <div className="relative">
            <Avatar name={user.fullName} avatarUrl={user.avatarUrl} size="lg" />
            <button onClick={() => avatarRef.current?.click()} className="absolute -bottom-1 -right-1 flex h-7 w-7 items-center justify-center rounded-full bg-ink-900 text-white shadow hover:bg-ink-700" title="Change photo">
              {savingAvatar ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
            </button>
            <input ref={avatarRef} type="file" accept="image/*" className="hidden" onChange={(e) => { void onAvatar(e.target.files); e.target.value = ""; }} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold text-ink-950">{user.fullName}</h2>
            <p className="truncate text-sm text-ink-500">{user.email}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {user.role && <Badge tone="blue">{user.role.name}</Badge>}
              <Badge tone={user.status === "active" ? "green" : "gray"}>{titleCase(user.status)}</Badge>
              {user.profile?.employeeCode && <Badge tone="gray">{user.profile.employeeCode}</Badge>}
              {user.profile?.designation && <Badge tone="violet">{user.profile.designation}</Badge>}
              {user.emailVerifiedAt ? <Badge tone="green">Email confirmed</Badge> : <Badge tone="amber">Email not confirmed</Badge>}
            </div>
            <p className="mt-2 text-[13px] text-ink-500">
              {deptName(typeof user.profile?.department === "string" || (user.profile?.department && typeof user.profile.department === "object") ? user.profile!.department as any : null, departments.data)}
              {user.profile?.manager && typeof user.profile.manager === "object" && (user.profile.manager as any).fullName ? ` · reports to ${(user.profile.manager as any).fullName}` : ""}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit(saveProfile)} className="mt-6 space-y-4 border-t border-ink-100 pt-5" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name" error={errors.fullName?.message}><Input {...register("fullName")} /></Field>
            <Field label="Phone" error={errors.phone?.message}><Input placeholder="+91 …" {...register("phone")} /></Field>
          </div>
          <Field label="Skills (comma separated)"><Input placeholder="React, Flutter, Figma…" {...register("skills")} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Timezone">
              <Select {...register("timezone")}>
                {[...new Set(TIMEZONES.map((t) => t.trim()))].map((tz) => <option key={tz} value={tz}>{tz.replace("_", " ")}</option>)}
              </Select>
            </Field>
            <div>
              <label className="label">Joined</label>
              <p className="flex h-10 items-center text-sm text-ink-600">{user.profile?.joiningDate ? fmtDateTime(user.profile.joiningDate) : "—"}</p>
            </div>
          </div>
          <Field label="About you"><Textarea rows={4} placeholder="A short bio for teammates…" {...register("bio")} /></Field>
          <p className="text-xs text-ink-400">Department, designation, manager and role are managed by administrators — contact an admin to change them.</p>
          <Button type="submit" loading={isSubmitting}>Save profile</Button>
        </form>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <NotificationPrefs />
        <ChangePassword />
      </div>

      <section className="card p-5 sm:p-6">
        <h2 className="flex items-center gap-2 text-base font-semibold text-ink-950"><MonitorSmartphone className="h-5 w-5 text-ink-400" />Active sessions</h2>
        <p className="mt-1 text-sm text-ink-500">Devices signed in to your account. Revoking a session signs that device out immediately.</p>
        <div className="mt-4 space-y-2">
          {(sessionsQ.data ?? []).map((s) => (
            <div key={s.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-ink-100 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-sm font-medium text-ink-900">
                  {s.userAgent ? s.userAgent.slice(0, 70) : "Unknown device"}
                  {s.current && <Badge tone="green">this device</Badge>}
                </p>
                <p className="text-xs text-ink-400">IP {s.ip || "—"} · signed in {fmtDateTime(s.createdAt)} · last used {fmtDateTime(s.lastUsedAt)}</p>
              </div>
              <Button variant="dangerGhost" size="sm" disabled={sessionsQ.isFetching} onClick={async () => {
                try { await api.del(`/api/auth/sessions/${s.id}`); toast("Session revoked."); sessionsQ.refetch(); }
                catch (e) { toast(errMessage(e), "error"); }
              }}>Revoke</Button>
            </div>
          ))}
          {sessionsQ.isLoading && <p className="text-sm text-ink-400">Loading sessions…</p>}
          {!sessionsQ.isLoading && (sessionsQ.data ?? []).length === 0 && <EmptyState title="No active sessions" />}
        </div>
      </section>

      <section className="card p-5 sm:p-6">
        <h2 className="flex items-center gap-2 text-base font-semibold text-ink-950"><ShieldCheck className="h-5 w-5 text-ink-400" />Your permissions & recent security activity</h2>
        <p className="mt-3 text-sm text-ink-600">
          Role <b className="font-medium text-ink-900">{user.role?.name}</b> grants {user.permissions.length} permission(s):
        </p>
        <div className="mt-2 flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
          {user.permissions.map((p) => <Badge key={p} tone="gray">{p}</Badge>)}
          {user.permissions.length === 0 && <span className="text-sm text-ink-400">None explicitly granted.</span>}
        </div>
        <div className="mt-5 border-t border-ink-100 pt-4">
          <p className="mb-2 text-[13px] font-semibold text-ink-800">Recent account activity</p>
          {(activityQ.data?.audit ?? []).slice(0, 10).map((a) => (
            <p key={a.id} className="flex justify-between py-1 text-[13px] text-ink-600"><span>{titleCase(a.action.replace(/_/g, " "))}</span><span className="text-ink-400">{fmtDateTime(a.createdAt)}</span></p>
          ))}
          {activityQ.isLoading && <p className="text-sm text-ink-400">Loading…</p>}
          {!activityQ.isLoading && (activityQ.data?.audit ?? []).length === 0 && <p className="text-sm text-ink-400">No recorded activity yet.</p>}
        </div>
      </section>
    </div>
  );
}

const PREFS: { key: string; label: string; hint: string }[] = [
  { key: "inApp", label: "In-app notifications", hint: "Master switch for the notification center." },
  { key: "taskAssigned", label: "Task assignments & updates", hint: "When tasks are assigned or commented on." },
  { key: "mentions", label: "Mentions", hint: "When someone @mentions you." },
  { key: "messages", label: "Direct & group messages", hint: "New messages in your conversations." },
  { key: "files", label: "File sharing", hint: "When a file is shared with you." },
  { key: "announcements", label: "Announcements", hint: "Company and department announcements." },
  { key: "meetings", label: "Meeting invitations & reminders", hint: "Calendar invites, updates, cancellations and 30-min reminders." },
  { key: "email", label: "Email notifications", hint: "Requires configured email infrastructure." },
];

function NotificationPrefs() {
  const { user, refreshUser } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const prefs = user?.notificationPrefs ?? {};
  const toggle = async (key: string, value: boolean) => {
    setBusy(key);
    try {
      await api.patch("/api/auth/me/preferences", { notificationPrefs: { [key]: value } });
      await refreshUser();
      toast("Preference saved.");
    } catch (e) { toast(errMessage(e), "error"); } finally { setBusy(null); }
  };
  return (
    <section className="card p-5 sm:p-6">
      <h2 className="text-base font-semibold text-ink-950">Notification preferences</h2>
      <div className="mt-4 space-y-3">
        {PREFS.map((p) => {
          const on = prefs[p.key] !== false && p.key !== "email" ? prefs[p.key] ?? true : prefs[p.key] ?? false;
          const checked = p.key === "email" ? !!prefs.email : prefs[p.key] !== false;
          void on;
          return (
            <label key={p.key} className="flex items-start justify-between gap-3">
              <span>
                <span className="block text-sm font-medium text-ink-900">{p.label}</span>
                <span className="block text-xs text-ink-400">{p.hint}</span>
              </span>
              <button type="button" role="switch" aria-checked={checked} disabled={busy === p.key} onClick={() => void toggle(p.key, !checked)}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? "bg-brand-600" : "bg-ink-200"}`}>
                <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${checked ? "left-[22px]" : "left-0.5"}`} />
                {busy === p.key && <Loader2 className="absolute inset-0 m-auto h-3.5 w-3.5 animate-spin text-white" />}
              </button>
            </label>
          );
        })}
      </div>
    </section>
  );
}

const pwSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, "At least 8 characters"),
  confirm: z.string(),
}).refine((v) => v.newPassword === v.confirm, { message: "Passwords do not match", path: ["confirm"] });

function ChangePassword() {
  const { register, handleSubmit, reset, formState: { errors, isSubmitting } } = useForm<z.infer<typeof pwSchema>>({ resolver: zodResolver(pwSchema) });
  const submit = async (vals: z.infer<typeof pwSchema>) => {
    try {
      await api.post("/api/auth/change-password", { currentPassword: vals.currentPassword, newPassword: vals.newPassword });
      toast("Password changed. Other devices have been signed out.");
      reset();
    } catch (e) { toast(errMessage(e), "error"); }
  };
  return (
    <section className="card p-5 sm:p-6">
      <h2 className="flex items-center gap-2 text-base font-semibold text-ink-950"><KeyRound className="h-5 w-5 text-ink-400" />Change password</h2>
      <form onSubmit={handleSubmit(submit)} className="mt-4 space-y-3" noValidate>
        <Field label="Current password" error={errors.currentPassword?.message}><Input type="password" autoComplete="current-password" {...register("currentPassword")} /></Field>
        <Field label="New password" error={errors.newPassword?.message}><Input type="password" autoComplete="new-password" {...register("newPassword")} /></Field>
        <Field label="Confirm new password" error={errors.confirm?.message}><Input type="password" autoComplete="new-password" {...register("confirm")} /></Field>
        <Button type="submit" loading={isSubmitting}>Update password</Button>
        <p className="text-xs text-ink-400">Changing your password signs out your other sessions.</p>
      </form>
    </section>
  );
}
