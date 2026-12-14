import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Pencil, Plus, Search, ShieldCheck, Trash2 } from "lucide-react";
import { api } from "../../lib/api";
import { useRoles } from "../../lib/hooks";
import { useAuth } from "../../store/AuthContext";
import type { PermissionItem, RoleItem } from "../../lib/types";
import { cn, errMessage } from "../../lib/utils";
import { Badge, Button, ConfirmDialog, EmptyState, Field, Input, LoadingRows, Modal, Textarea, toast } from "../../components/ui";

export function PermissionEditor({ value, onChange, disabled }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const catalogQ = useQuery({ queryKey: ["permissions-catalog"], queryFn: () => api.get<PermissionItem[]>("/api/permissions") });
  const [filter, setFilter] = useState("");
  const catalog = catalogQ.data ?? [];
  const groups = useMemo(() => {
    const map = new Map<string, PermissionItem[]>();
    for (const p of catalog) {
      if (filter && !`${p.code} ${p.label}`.toLowerCase().includes(filter.toLowerCase())) continue;
      map.set(p.group, [...(map.get(p.group) ?? []), p]);
    }
    return [...map.entries()];
  }, [catalog, filter]);

  const toggle = (code: string) => onChange(value.includes(code) ? value.filter((v) => v !== code) : [...value, code]);
  const setGroup = (codes: string[], on: boolean) => {
    const next = new Set(value);
    codes.forEach((c) => (on ? next.add(c) : next.delete(c)));
    onChange([...next]);
  };

  if (catalogQ.isLoading) return <LoadingRows rows={3} />;
  return (
    <div>
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter permissions…" className="input pl-9" disabled={disabled} />
      </div>
      <p className="mb-3 text-xs text-ink-400">{value.length} permission(s) selected. The backend enforces these on every API call — hiding buttons is never the only protection.</p>
      <div className="max-h-[420px] space-y-4 overflow-y-auto pr-1">
        {groups.map(([group, perms]) => {
          const allOn = perms.every((p) => value.includes(p.code));
          return (
            <div key={group}>
              <div className="mb-1.5 flex items-center justify-between">
                <p className="text-[13px] font-semibold text-ink-800">{group}</p>
                <button type="button" disabled={disabled} className="text-xs font-medium text-brand-700 hover:underline disabled:text-ink-300" onClick={() => setGroup(perms.map((p) => p.code), !allOn)}>
                  {allOn ? "Clear group" : "Select group"}
                </button>
              </div>
              <div className="grid gap-1 sm:grid-cols-2">
                {perms.map((p) => (
                  <label key={p.code} className={cn("flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2", value.includes(p.code) ? "border-brand-200 bg-brand-50/60" : "border-ink-100 hover:bg-ink-50")}>
                    <input type="checkbox" checked={value.includes(p.code)} disabled={disabled} onChange={() => toggle(p.code)} className="mt-0.5 h-4 w-4 accent-brand-600" />
                    <span><span className="block text-[13px] font-medium text-ink-900">{p.label}</span><span className="block font-mono text-[11px] text-ink-400">{p.code}</span></span>
                  </label>
                ))}
              </div>
            </div>
          );
        })}
        {groups.length === 0 && <p className="py-6 text-center text-sm text-ink-400">No permissions match.</p>}
      </div>
    </div>
  );
}

const roleSchema = z.object({
  name: z.string().min(1).max(80),
  code: z.string().min(2).max(40).regex(/^[a-z0-9_]+$/, "Lowercase letters, digits and underscores"),
  description: z.string().max(500).optional(),
  privilegeLevel: z.string().optional(),
});

export default function AdminRoles() {
  const { user, hasPermission } = useAuth();
  const rolesQ = useRoles();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftPerms, setDraftPerms] = useState<string[] | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editRole, setEditRole] = useState<RoleItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RoleItem | null>(null);

  const roles = rolesQ.data ?? [];
  const selected = roles.find((r) => r.id === selectedId) ?? roles[0];
  useEffect(() => { if (!selectedId && roles[0]) setSelectedId(roles[0].id); }, [roles, selectedId]);
  useEffect(() => { setDraftPerms(null); }, [selected?.id]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["roles"] });
  const savePermsMut = useMutation({
    mutationFn: (perms: string[]) => api.patch(`/api/roles/${selected!.id}/permissions`, { permissions: perms }),
    onSuccess: () => { toast("Permissions saved."); setDraftPerms(null); invalidate(); },
    onError: (e) => toast(errMessage(e), "error"),
  });
  const deleteMut = useMutation({
    mutationFn: (r: RoleItem) => api.del(`/api/roles/${r.id}`),
    onSuccess: () => { toast("Role deleted."); setDeleteTarget(null); setSelectedId(null); invalidate(); },
    onError: (e) => toast(errMessage(e), "error"),
  });

  const canManage = hasPermission("roles.manage");
  const myPrivilege = user?.role?.privilegeLevel ?? 0;
  const perms = draftPerms ?? selected?.permissions ?? [];
  const dirty = !!selected && draftPerms !== null && draftPerms.join(",") !== [...selected.permissions].sort().join(",") && [...draftPerms].sort().join(",") !== [...selected.permissions].sort().join(",");

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-ink-500">
          Roles define <b className="font-medium text-ink-800">permissions</b>. Designations (job titles like “Flutter Developer”) are separate and managed under Organization.
          Only Super Admins can assign the Super Admin role; nobody can assign a role at or above their own privilege.
        </p>
        {canManage && <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" />New role</Button>}
      </div>

      {rolesQ.isLoading ? <LoadingRows rows={5} /> : rolesQ.isError ? (
        <EmptyState title="Couldn't load roles" description={errMessage(rolesQ.error)} action={<Button onClick={() => rolesQ.refetch()}>Retry</Button>} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
          <div className="card divide-y divide-ink-100 overflow-hidden self-start">
            {roles.map((r) => (
              <button key={r.id} onClick={() => setSelectedId(r.id)} className={cn("flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-ink-50", selected?.id === r.id && "bg-brand-50")}>
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-ink-100 text-ink-500"><ShieldCheck className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-ink-900">{r.name} {r.isSystem && <Badge tone="gray" className="ml-1">system</Badge>}</span>
                  <span className="block truncate text-xs text-ink-400">{r.code} · privilege {r.privilegeLevel} · {r.userCount} employee(s)</span>
                </span>
              </button>
            ))}
          </div>

          {selected && (
            <div className="card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-ink-950">{selected.name}</h3>
                  <p className="mt-0.5 text-sm text-ink-500">{selected.description || "No description."}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <Badge tone="blue">{selected.code}</Badge>
                    <Badge tone="gray">Privilege {selected.privilegeLevel}</Badge>
                    <Badge tone="gray">{selected.permissions.length} permissions</Badge>
                    <Badge tone="gray">{selected.userCount} employee(s)</Badge>
                  </div>
                </div>
                {canManage && selected.privilegeLevel < myPrivilege || (canManage && user?.role?.code === "super_admin") ? (
                  <div className="flex gap-2">
                    <Button variant="secondary" size="sm" onClick={() => setEditRole(selected)}><Pencil className="h-4 w-4" />Edit role</Button>
                    {!selected.isSystem && <Button variant="dangerGhost" size="sm" onClick={() => setDeleteTarget(selected)}><Trash2 className="h-4 w-4" />Delete</Button>}
                  </div>
                ) : null}
              </div>

              <div className="mt-5 border-t border-ink-100 pt-4">
                <div className="mb-3 flex items-center justify-between">
                  <h4 className="text-sm font-semibold text-ink-950">Permissions</h4>
                  {canManage && (selected.code !== "super_admin" || user?.role?.code === "super_admin") && (
                    <span className="flex gap-2">
                      {dirty && <Button variant="secondary" size="sm" onClick={() => setDraftPerms(null)}>Discard changes</Button>}
                      <Button size="sm" disabled={!dirty} loading={savePermsMut.isPending} onClick={() => savePermsMut.mutate(perms)}>Save permissions</Button>
                    </span>
                  )}
                </div>
                {selected.code === "super_admin" && user?.role?.code !== "super_admin" ? (
                  <p className="text-sm text-ink-500">Super Admin permissions are fixed to full access and can only be modified by a Super Admin.</p>
                ) : (
                  <PermissionEditor value={perms} onChange={setDraftPerms} disabled={!canManage} />
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {createOpen && <RoleFormModal onClose={() => setCreateOpen(false)} onDone={() => { setCreateOpen(false); invalidate(); }} />}
      {editRole && <RoleFormModal role={editRole} onClose={() => setEditRole(null)} onDone={() => { setEditRole(null); invalidate(); }} />}
      <ConfirmDialog open={!!deleteTarget} title="Delete this role?" message={`Role "${deleteTarget?.name}" will be deleted. It currently has ${deleteTarget?.userCount ?? 0} employee(s) — deletion is blocked if anyone still has it.`} confirmLabel="Delete role" loading={deleteMut.isPending}
        onCancel={() => setDeleteTarget(null)} onConfirm={() => deleteTarget && deleteMut.mutate(deleteTarget)} />
    </div>
  );
}

function RoleFormModal({ role, onClose, onDone }: { role?: RoleItem; onClose: () => void; onDone: () => void }) {
  const [perms, setPerms] = useState<string[]>(role?.permissions ?? []);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<z.infer<typeof roleSchema>>({
    resolver: zodResolver(roleSchema),
    defaultValues: role ? { name: role.name, code: role.code, description: role.description, privilegeLevel: String(role.privilegeLevel) } : { privilegeLevel: "20" },
  });
  const submit = async (vals: z.infer<typeof roleSchema>) => {
    const body = { name: vals.name, code: vals.code, description: vals.description || undefined, privilegeLevel: vals.privilegeLevel ? Number(vals.privilegeLevel) : undefined, permissions: perms };
    try {
      if (role) await api.patch(`/api/roles/${role.id}`, body);
      else await api.post("/api/roles", body);
      toast(role ? "Role updated." : "Role created.");
      onDone();
    } catch (e) { toast(errMessage(e), "error"); }
  };
  return (
    <Modal open onClose={onClose} title={role ? `Edit role — ${role.name}` : "Create role"} wide>
      <form onSubmit={handleSubmit(submit)} className="space-y-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Role name" error={errors.name?.message}><Input placeholder="e.g. Support Lead" {...register("name")} autoFocus /></Field>
          <Field label="Code" error={errors.code?.message} hint="lowercase_roles"><Input placeholder="support_lead" {...register("code")} disabled={role?.isSystem} /></Field>
          <Field label="Privilege level (0–100)" error={errors.privilegeLevel?.message} hint="Must be below your own. Higher = more powerful."><Input type="number" min={0} max={100} {...register("privilegeLevel")} /></Field>
        </div>
        <Field label="Description"><Textarea rows={2} {...register("description")} /></Field>
        <div>
          <p className="label">Permissions</p>
          <PermissionEditor value={perms} onChange={setPerms} />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isSubmitting}>{role ? "Save role" : "Create role"}</Button>
        </div>
      </form>
    </Modal>
  );
}
