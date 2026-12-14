import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { BookOpen, Eye, FileText, Megaphone, Pencil, Pin, Plus, Search, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { useDepartments, useAllProjects, deptName } from "../lib/hooks";
import { useAuth } from "../store/AuthContext";
import type { AnnouncementItem, KnowledgeItem, Paged } from "../lib/types";
import { cn, errMessage, fmtDate, fmtDateTime, timeAgo, titleCase } from "../lib/utils";
import { Avatar, Badge, Button, ConfirmDialog, EmptyState, Field, Input, LoadingRows, Modal, PageHeader, Select, Tabs, Textarea, toast } from "../components/ui";

const KINDS = ["document", "policy", "sop", "meeting_notes", "template"] as const;
const KIND_LABEL: Record<string, string> = { document: "Document", policy: "Policy", sop: "SOP", meeting_notes: "Meeting notes", template: "Template", announcement_doc: "Announcement" };

const docSchema = z.object({
  title: z.string().min(1, "Title required").max(300),
  kind: z.enum(KINDS).default("document"),
  visibility: z.enum(["company", "department", "private"]).default("company"),
  department: z.string().optional(), project: z.string().optional(),
  tags: z.string().max(300).optional(), content: z.string().max(200000).optional(),
});

function DocFormModal({ open, onClose, doc }: { open: boolean; onClose: () => void; doc?: KnowledgeItem }) {
  const queryClient = useQueryClient();
  const departments = useDepartments();
  const projects = useAllProjects(50);
  const [preview, setPreview] = useState(false);
  const { register, handleSubmit, watch, formState: { errors, isSubmitting } } = useForm<z.infer<typeof docSchema>>({
    resolver: zodResolver(docSchema),
    defaultValues: doc ? {
      title: doc.title, kind: (KINDS.includes(doc.kind as any) ? doc.kind : "document") as any,
      visibility: doc.visibility as any, department: doc.department ?? "", project: doc.project ?? "",
      tags: doc.tags.join(", "), content: doc.content,
    } : { kind: "document", visibility: "company" },
  });
  const content = watch("content") ?? "";
  const onSubmit = async (vals: z.infer<typeof docSchema>) => {
    const body = {
      title: vals.title, kind: vals.kind, visibility: vals.visibility,
      department: vals.department || null, project: vals.project || null,
      tags: (vals.tags ?? "").split(",").map((s) => s.trim()).filter(Boolean), content: vals.content ?? "",
    };
    try {
      if (doc) { await api.patch(`/api/knowledge/${doc.id}`, body); toast("Document updated (new version saved)."); }
      else { await api.post("/api/knowledge", body); toast("Document created."); }
      queryClient.invalidateQueries({ queryKey: ["knowledge"] });
      onClose();
    } catch (e) { toast(errMessage(e), "error"); }
  };
  return (
    <Modal open={open} onClose={onClose} title={doc ? "Edit document" : "New document"} wide>
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <Field label="Title" error={errors.title?.message}><Input placeholder="e.g. Remote work policy" {...register("title")} autoFocus /></Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Type"><Select {...register("kind")}>{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</Select></Field>
          <Field label="Visibility"><Select {...register("visibility")}><option value="company">Company-wide</option><option value="department">Department</option><option value="private">Private</option></Select></Field>
          <Field label="Tags"><Input placeholder="onboarding, engineering" {...register("tags")} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Department"><Select {...register("department")}><option value="">None</option>{(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
          <Field label="Project"><Select {...register("project")}><option value="">None</option>{(projects.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        </div>
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label className="label mb-0">Content (Markdown)</label>
            <div className="flex rounded-lg border border-ink-200 p-0.5 text-xs font-medium">
              <button type="button" onClick={() => setPreview(false)} className={cn("rounded-md px-2.5 py-1", !preview && "bg-ink-900 text-white")}>Write</button>
              <button type="button" onClick={() => setPreview(true)} className={cn("rounded-md px-2.5 py-1", preview && "bg-ink-900 text-white")}>Preview</button>
            </div>
          </div>
          {preview ? (
            <div className="min-h-[220px] whitespace-pre-wrap rounded-xl border border-ink-200 bg-ink-50/60 px-4 py-3 text-sm leading-relaxed text-ink-800">{content || <span className="text-ink-400">Nothing to preview yet.</span>}</div>
          ) : (
            <Textarea rows={11} placeholder={"# Heading\n\nWrite in Markdown: **bold**, lists, links…\n\n- First point\n- Second point"} {...register("content")} className="font-mono text-[13px]" />
          )}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isSubmitting}>{doc ? "Save new version" : "Create document"}</Button>
        </div>
      </form>
    </Modal>
  );
}

export default function KnowledgePage() {
  const { user, hasPermission } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "announcements" ? "announcements" : "documents";
  const setTab = (t: string) => { const p = new URLSearchParams(params); if (t === "announcements") p.set("tab", "announcements"); else p.delete("tab"); setParams(p); };
  const departments = useDepartments();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [dept, setDept] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [editDoc, setEditDoc] = useState<KnowledgeItem | null>(null);
  const [viewDoc, setViewDoc] = useState<KnowledgeItem | null>(null);
  const [announceOpen, setAnnounceOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<KnowledgeItem | null>(null);
  const [deleteAnn, setDeleteAnn] = useState<AnnouncementItem | null>(null);

  const qs = new URLSearchParams({ limit: "100" });
  if (search.trim()) qs.set("search", search.trim());
  if (kind) qs.set("kind", kind);
  if (dept) qs.set("department", dept);
  const docsQ = useQuery({ queryKey: ["knowledge", search, kind, dept], queryFn: () => api.get<Paged<KnowledgeItem>>(`/api/knowledge?${qs}`), enabled: tab === "documents" });
  const annQ = useQuery({ queryKey: ["announcements"], queryFn: () => api.get<AnnouncementItem[]>("/api/announcements"), enabled: tab === "announcements" });

  const deleteMut = useMutation({
    mutationFn: (d: KnowledgeItem) => api.del(`/api/knowledge/${d.id}`),
    onSuccess: () => { toast("Document archived."); setDeleteTarget(null); queryClient.invalidateQueries({ queryKey: ["knowledge"] }); },
    onError: (e) => toast(errMessage(e), "error"),
  });
  const deleteAnnMut = useMutation({
    mutationFn: (a: AnnouncementItem) => api.del(`/api/announcements/${a.id}`),
    onSuccess: () => { toast("Announcement removed."); setDeleteAnn(null); queryClient.invalidateQueries({ queryKey: ["announcements"] }); },
    onError: (e) => toast(errMessage(e), "error"),
  });

  const canEditDoc = (d: KnowledgeItem) => hasPermission("knowledge.update") && (d.visibility !== "private" || d.createdBy?.id === user?.id || d.createdBy?.id === user?.id);
  const canDeleteDoc = (d: KnowledgeItem) => hasPermission("knowledge.delete") || d.createdBy?.id === user?.id;
  void useMemo;

  return (
    <div>
      <PageHeader title="Knowledge Base" subtitle="Company documents, policies, SOPs and meeting notes — versioned and searchable."
        actions={tab === "documents" && hasPermission("knowledge.create") ? <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" />New document</Button> : undefined} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "documents", label: "Documents" }, { id: "announcements", label: "Announcements" }]} />

      <div className="mt-4">
        {tab === "documents" ? (
          <>
            <div className="mb-4 flex flex-col gap-3 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search documents…" className="input pl-9" />
              </div>
              <Select value={kind} onChange={(e) => setKind(e.target.value)} className="sm:w-48">
                <option value="">All types</option>{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </Select>
              <Select value={dept} onChange={(e) => setDept(e.target.value)} className="sm:w-52">
                <option value="">All departments</option>{(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </div>
            {docsQ.isLoading ? <LoadingRows rows={5} /> : docsQ.isError ? (
              <EmptyState title="Couldn't load documents" description={errMessage(docsQ.error)} action={<Button onClick={() => docsQ.refetch()}>Retry</Button>} />
            ) : (docsQ.data?.items ?? []).length === 0 ? (
              <div className="card"><EmptyState icon={<BookOpen className="h-6 w-6" />} title="No documents found" description="Try another search, or create the first document." action={hasPermission("knowledge.create") ? <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" />New document</Button> : undefined} /></div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {(docsQ.data?.items ?? []).map((d) => (
                  <article key={d.id} className="card flex flex-col p-5">
                    <div className="flex items-center justify-between">
                      <Badge tone={d.kind === "policy" ? "violet" : d.kind === "sop" ? "blue" : "gray"}>{KIND_LABEL[d.kind] ?? titleCase(d.kind)}</Badge>
                      <span className="flex items-center gap-1">
                        <Button variant="ghost" size="icon" title="Read" onClick={() => setViewDoc(d)}><Eye className="h-4 w-4" /></Button>
                        {canEditDoc(d) && <Button variant="ghost" size="icon" title="Edit" onClick={() => setEditDoc(d)}><Pencil className="h-4 w-4" /></Button>}
                        {canDeleteDoc(d) && <Button variant="ghost" size="icon" title="Archive" onClick={() => setDeleteTarget(d)}><Trash2 className="h-4 w-4 text-red-500" /></Button>}
                      </span>
                    </div>
                    <button className="mt-2 text-left" onClick={() => setViewDoc(d)}>
                      <h3 className="line-clamp-2 font-semibold leading-snug text-ink-950 hover:text-brand-700">{d.title}</h3>
                      <p className="mt-1.5 line-clamp-3 text-sm text-ink-500">{d.content.replace(/[#>*`-]/g, "").trim().slice(0, 180) || "No content yet."}</p>
                    </button>
                    <div className="mt-auto pt-4 text-xs text-ink-400">
                      <span>{d.department ? deptName(d.department, departments.data) : "Company-wide"} · v{d.version}</span>
                      <span className="mt-1 flex items-center gap-1.5">
                        {d.lastEditedBy && <Avatar name={d.lastEditedBy.fullName} avatarUrl={d.lastEditedBy.avatarUrl} size="xs" />}
                        edited {timeAgo(d.updatedAt)} by {d.lastEditedBy?.fullName ?? "—"}
                      </span>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="mb-4 flex justify-end">
              {hasPermission("announcements.manage") && <Button onClick={() => setAnnounceOpen(true)}><Megaphone className="h-4 w-4" />New announcement</Button>}
            </div>
            {annQ.isLoading ? <LoadingRows rows={3} /> : (annQ.data ?? []).length === 0 ? (
              <div className="card"><EmptyState icon={<Megaphone className="h-6 w-6" />} title="No announcements" description="Company announcements will appear here." /></div>
            ) : (
              <div className="space-y-3">
                {(annQ.data ?? []).map((a) => (
                  <article key={a.id} className={cn("card p-5", a.pinned && "border-amber-200 bg-amber-50/40")}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="flex items-center gap-2 font-semibold text-ink-950">{a.title}{a.pinned && <Pin className="h-4 w-4 text-amber-600" />}</h3>
                        <p className="mt-1 text-xs text-ink-400">{a.audience === "company" ? "Whole company" : deptName(a.department, departments.data)} · {fmtDate(a.createdAt)} by {a.author?.fullName ?? "—"}</p>
                      </div>
                      {hasPermission("announcements.manage") && <Button variant="dangerGhost" size="sm" onClick={() => setDeleteAnn(a)}><Trash2 className="h-4 w-4" /></Button>}
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-ink-700">{a.body}</p>
                  </article>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {createOpen && <DocFormModal open onClose={() => setCreateOpen(false)} />}
      {editDoc && <DocFormModal key={editDoc.id} open onClose={() => setEditDoc(null)} doc={editDoc} />}
      {announceOpen && <AnnouncementModal onClose={() => setAnnounceOpen(false)} />}
      {viewDoc && <DocViewModal doc={viewDoc} onClose={() => setViewDoc(null)} onEdit={() => { setEditDoc(viewDoc); setViewDoc(null); }} canEdit={canEditDoc(viewDoc)} />}
      <ConfirmDialog open={!!deleteTarget} title="Archive this document?" message={`"${deleteTarget?.title}" will be archived and hidden from the knowledge base. Version history is preserved in the database.`} confirmLabel="Archive" loading={deleteMut.isPending}
        onCancel={() => setDeleteTarget(null)} onConfirm={() => deleteTarget && deleteMut.mutate(deleteTarget)} />
      <ConfirmDialog open={!!deleteAnn} title="Remove announcement?" message="This announcement will be hidden for everyone." confirmLabel="Remove" loading={deleteAnnMut.isPending}
        onCancel={() => setDeleteAnn(null)} onConfirm={() => deleteAnn && deleteAnnMut.mutate(deleteAnn)} />
    </div>
  );
}

function DocViewModal({ doc, onClose, onEdit, canEdit }: { doc: KnowledgeItem; onClose: () => void; onEdit: () => void; canEdit: boolean }) {
  const departments = useDepartments();
  const [showHistory, setShowHistory] = useState(false);
  return (
    <Modal open onClose={onClose} title={doc.title} wide>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-ink-500">
        <Badge tone="gray">{KIND_LABEL[doc.kind] ?? doc.kind}</Badge>
        <span>{doc.department ? deptName(doc.department, departments.data) : "Company-wide"}</span>
        <span>· v{doc.version}</span>
        <span>· edited {fmtDateTime(doc.updatedAt)} by {doc.lastEditedBy?.fullName ?? "—"}</span>
        <span className="flex-1" />
        <button className="font-medium text-brand-700 hover:underline" onClick={() => setShowHistory((v) => !v)}>{showHistory ? "Hide" : "Version history"}</button>
        {canEdit && <Button size="sm" variant="secondary" onClick={onEdit}><Pencil className="h-3.5 w-3.5" />Edit</Button>}
      </div>
      {showHistory && (
        <div className="mb-4 rounded-xl bg-ink-50 p-3">
          <ul className="space-y-1 text-sm text-ink-600">
            {(doc.versionHistory ?? []).map((v) => <li key={v.version}><b className="font-medium text-ink-900">v{v.version}</b> — {fmtDateTime(v.editedAt)}</li>)}
            {(doc.versionHistory ?? []).length === 0 && <li>No history recorded.</li>}
          </ul>
        </div>
      )}
      <div className="max-h-[55vh] overflow-y-auto whitespace-pre-wrap rounded-xl border border-ink-100 bg-ink-50/50 px-5 py-4 text-sm leading-relaxed text-ink-800">
        {doc.content || <span className="text-ink-400">No content.</span>}
      </div>
      {doc.tags.length > 0 && <div className="mt-3 flex gap-1.5">{doc.tags.map((t) => <Badge key={t} tone="gray">{t}</Badge>)}</div>}
    </Modal>
  );
}

const annSchema = z.object({
  title: z.string().min(1).max(300), body: z.string().min(1).max(20000),
  audience: z.enum(["company", "department"]).default("company"), department: z.string().optional(),
  pinned: z.boolean().default(false),
});
function AnnouncementModal({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const departments = useDepartments();
  const { register, handleSubmit, watch, formState: { errors, isSubmitting } } = useForm<z.infer<typeof annSchema>>({ resolver: zodResolver(annSchema), defaultValues: { audience: "company" } });
  const audience = watch("audience");
  const onSubmit = async (vals: z.infer<typeof annSchema>) => {
    try {
      await api.post("/api/announcements", { ...vals, department: vals.audience === "department" ? vals.department : undefined });
      toast("Announcement published — the audience has been notified.");
      queryClient.invalidateQueries({ queryKey: ["announcements"] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      onClose();
    } catch (e) { toast(errMessage(e), "error"); }
  };
  return (
    <Modal open onClose={onClose} title="New announcement">
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <Field label="Title" error={errors.title?.message}><Input placeholder="e.g. Holiday notice" {...register("title")} autoFocus /></Field>
        <Field label="Message" error={errors.body?.message}><Textarea rows={5} {...register("body")} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Audience"><Select {...register("audience")}><option value="company">Whole company</option><option value="department">One department</option></Select></Field>
          {audience === "department" ? (
            <Field label="Department" error={errors.department?.message}><Select {...register("department")} defaultValue=""><option value="">Select…</option>{(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
          ) : <span />}
        </div>
        <label className="flex items-center gap-2 text-sm text-ink-700"><input type="checkbox" className="h-4 w-4 accent-brand-600" {...register("pinned")} /> Pin to top</label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isSubmitting}><Megaphone className="h-4 w-4" />Publish</Button>
        </div>
      </form>
    </Modal>
  );
}
