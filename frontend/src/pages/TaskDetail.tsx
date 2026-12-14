import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarDays, CheckSquare, CornerDownRight, History, MessageSquare, Paperclip, Plus, Trash2, FolderOpen, Download } from "lucide-react";
import { api, downloadFileObjectUrl, triggerDownload } from "../lib/api";
import { useAllProjects, useDepartments, deptName } from "../lib/hooks";
import { useAuth } from "../store/AuthContext";
import type { TaskActivityItem, TaskComment, TaskItem } from "../lib/types";
import { cn, errMessage, fileSize, fmtDate, fmtDateTime, timeAgo, titleCase } from "../lib/utils";
import { Avatar, Badge, Button, ConfirmDialog, Field, Input, LoadingRows, Select, Textarea, toast } from "../components/ui";
import { FileAttachPicker, UserMultiPicker, summaryLabel } from "../components/pickers";
import { TASK_PRIORITIES, TASK_STATUSES, TaskBadges } from "./Tasks";

interface DetailData {
  task: TaskItem;
  comments: TaskComment[];
  activity: TaskActivityItem[];
  dependencies: { id: string; title: string; status: string }[];
  attachmentFiles: { id: string; name: string; mimeType: string; size: number }[];
}

export default function TaskDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, hasPermission } = useAuth();
  const [commentBody, setCommentBody] = useState("");
  const [mentionIds, setMentionIds] = useState<string[]>([]);
  const [showMentions, setShowMentions] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [addChecklist, setAddChecklist] = useState("");
  const [addSubtask, setAddSubtask] = useState("");
  const [editingDesc, setEditingDesc] = useState<string | null>(null);

  const detail = useQuery({
    queryKey: ["task", id],
    queryFn: () => api.get<DetailData>(`/api/tasks/${id}`),
    enabled: !!id,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["task", id] });
    queryClient.invalidateQueries({ queryKey: ["tasks"] });
    queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const patchMut = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch<{ task: TaskItem }>(`/api/tasks/${id}`, body),
    onSuccess: () => invalidate(),
    onError: (e) => toast(errMessage(e), "error"),
  });
  const commentMut = useMutation({
    mutationFn: () => api.post(`/api/tasks/${id}/comments`, { body: commentBody, mentions: mentionIds }),
    onSuccess: () => { setCommentBody(""); setMentionIds([]); setShowMentions(false); invalidate(); },
    onError: (e) => toast(errMessage(e), "error"),
  });
  const deleteMut = useMutation({
    mutationFn: () => api.del(`/api/tasks/${id}`),
    onSuccess: () => { toast("Task deleted."); queryClient.invalidateQueries({ queryKey: ["tasks"] }); navigate("/tasks"); },
    onError: (e) => toast(errMessage(e), "error"),
  });

  if (detail.isLoading) return <LoadingRows rows={6} />;
  if (detail.isError || !detail.data) {
    return (
      <div className="card p-8 text-center">
        <p className="font-medium text-ink-900">Couldn't load this task</p>
        <p className="mt-1 text-sm text-neutral-500">{errMessage(detail.error)}</p>
        <div className="mt-4 flex justify-center gap-2">
          <Button variant="secondary" onClick={() => navigate("/tasks")}><ArrowLeft className="h-4 w-4" />Back to tasks</Button>
          <Button onClick={() => detail.refetch()}>Retry</Button>
        </div>
      </div>
    );
  }

  const { task, comments, activity, dependencies, attachmentFiles } = detail.data;
  const fullEdit = hasPermission("tasks.update") || task.createdBy?.id === user?.id;
  const canComment = hasPermission("tasks.comment") || task.assignees.some((a) => a.id === user?.id) || task.createdBy?.id === user?.id;
  const checklistDone = task.checklist.filter((c) => c.done).length;

  const openAttachment = async (file: { id: string; name: string }) => {
    try {
      const url = await downloadFileObjectUrl(file.id);
      triggerDownload(url, file.name);
    } catch (e) { toast(errMessage(e), "error"); }
  };

  return (
    <div>
      <button onClick={() => navigate(-1)} className="mb-4 flex items-center gap-1.5 text-sm text-ink-500 hover:text-ink-900"><ArrowLeft className="h-4 w-4" />Back</button>
      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        <div className="space-y-4 min-w-0">
          <div className="card p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-ink-400">{task.code}{task.project && <> · <Link className="text-brand-700 hover:underline" to={`/projects/${task.project.id}`}>{task.project.name}</Link></>}</p>
                <h1 className="mt-1 text-xl font-semibold leading-snug text-ink-950"><TitleInput task={task} patchMut={patchMut} fullEdit={fullEdit} /></h1>
                <div className="mt-2.5 flex flex-wrap items-center gap-2"><TaskBadges task={task} />{task.recurrence !== "none" && <Badge tone="violet">Repeats {task.recurrence}</Badge>}</div>
              </div>
              {hasPermission("tasks.delete") && (
                <Button variant="dangerGhost" size="sm" onClick={() => setConfirmDelete(true)}><Trash2 className="h-4 w-4" />Delete</Button>
              )}
            </div>

            <div className="mt-5">
              <div className="mb-1.5 flex items-center justify-between">
                <p className="label mb-0">Description</p>
                {fullEdit && editingDesc === null && <button className="text-xs font-medium text-brand-700 hover:underline" onClick={() => setEditingDesc(task.description)}>Edit</button>}
              </div>
              {editingDesc !== null ? (
                <div>
                  <Textarea rows={5} value={editingDesc} onChange={(e) => setEditingDesc(e.target.value)} />
                  <div className="mt-2 flex justify-end gap-2">
                    <Button variant="secondary" size="sm" onClick={() => setEditingDesc(null)}>Cancel</Button>
                    <Button size="sm" loading={patchMut.isPending} onClick={() => { patchMut.mutate({ description: editingDesc }); setEditingDesc(null); }}>Save</Button>
                  </div>
                </div>
              ) : (
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-700">{task.description || <span className="text-ink-400">No description.</span>}</p>
              )}
            </div>

            <div className="mt-6 grid gap-3 sm:grid-cols-3">
              <Field label="Status">
                <Select value={task.status} disabled={patchMut.isPending} onChange={(e) => patchMut.mutate({ status: e.target.value })}>
                  {TASK_STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
                </Select>
              </Field>
              <Field label="Priority">
                <Select value={task.priority} disabled={!fullEdit || patchMut.isPending} onChange={(e) => patchMut.mutate({ priority: e.target.value })}>
                  {TASK_PRIORITIES.map((p) => <option key={p} value={p}>{titleCase(p)}</option>)}
                </Select>
              </Field>
              <Field label="Due date">
                <Input type="date" value={task.dueDate ? task.dueDate.slice(0, 10) : ""} disabled={!fullEdit}
                  onChange={(e) => patchMut.mutate({ dueDate: e.target.value || undefined })} />
              </Field>
            </div>
            {task.overdue && <p className="mt-2 flex items-center gap-1.5 text-sm font-medium text-red-600"><CalendarDays className="h-4 w-4" />Overdue — due {fmtDate(task.dueDate)}</p>}
            {!fullEdit && <p className="mt-2 text-xs text-ink-400">You can update the status, checklist and subtasks. Editing other fields requires the tasks.update permission.</p>}
          </div>

          {/* Checklist */}
          <section className="card p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-950"><CheckSquare className="h-4 w-4 text-ink-400" />Checklist <Badge tone="gray">{checklistDone}/{task.checklist.length}</Badge></h2>
            <div className="mt-3 space-y-1">
              {task.checklist.map((c) => (
                <label key={c.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-ink-50">
                  <input type="checkbox" checked={c.done} onChange={(e) => patchMut.mutate({
                    checklist: task.checklist.map((x) => x.id === c.id ? { ...x, done: e.target.checked, assignee: x.assignee?.id ?? null } : { ...x, assignee: x.assignee?.id ?? null }),
                  })} className="h-4 w-4 rounded border-ink-300 accent-brand-600" />
                  <span className={cn("flex-1 text-sm", c.done ? "text-ink-400 line-through" : "text-ink-800")}>{c.title}</span>
                  {c.assignee && <span className="flex items-center gap-1 text-xs text-ink-400"><Avatar name={c.assignee.fullName} avatarUrl={c.assignee.avatarUrl} size="xs" />{c.assignee.fullName.split(" ")[0]}</span>}
                </label>
              ))}
              {task.checklist.length === 0 && <p className="px-2 py-2 text-sm text-ink-400">No checklist items yet.</p>}
            </div>
            <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!addChecklist.trim()) return; patchMut.mutate({ checklist: [...task.checklist.map((x) => ({ ...x, assignee: x.assignee?.id ?? null })), { title: addChecklist.trim() }] }); setAddChecklist(""); }}>
              <Input value={addChecklist} onChange={(e) => setAddChecklist(e.target.value)} placeholder="Add checklist item…" />
              <Button type="submit" variant="secondary" disabled={!addChecklist.trim()}><Plus className="h-4 w-4" />Add</Button>
            </form>
          </section>

          {/* Subtasks */}
          <section className="card p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-950"><CornerDownRight className="h-4 w-4 text-ink-400" />Subtasks <Badge tone="gray">{task.subtasks.filter((s) => s.status === "completed").length}/{task.subtasks.length}</Badge></h2>
            <div className="mt-3 space-y-1.5">
              {task.subtasks.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center gap-2.5 rounded-lg border border-ink-100 px-3 py-2">
                  <span className={cn("h-2 w-2 rounded-full", s.status === "completed" ? "bg-emerald-500" : s.status === "in_progress" ? "bg-brand-500" : "bg-ink-300")} />
                  <span className={cn("min-w-0 flex-1 truncate text-sm", s.status === "completed" ? "text-ink-400 line-through" : "text-ink-800")}>{s.title}</span>
                  {s.assignee && <span className="flex items-center gap-1 text-xs text-ink-400"><Avatar name={s.assignee.fullName} avatarUrl={s.assignee.avatarUrl} size="xs" />{s.assignee.fullName.split(" ")[0]}</span>}
                  <Select value={s.status} className="w-36" onChange={(e) => patchMut.mutate({ subtasks: task.subtasks.map((x) => x.id === s.id ? { ...x, status: e.target.value, assignee: x.assignee?.id ?? null } : { ...x, assignee: x.assignee?.id ?? null }) })}>
                    {TASK_STATUSES.map((st) => <option key={st} value={st}>{titleCase(st)}</option>)}
                  </Select>
                </div>
              ))}
              {task.subtasks.length === 0 && <p className="px-1 py-1 text-sm text-ink-400">No subtasks yet.</p>}
            </div>
            <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!addSubtask.trim()) return; patchMut.mutate({ subtasks: [...task.subtasks.map((x) => ({ ...x, assignee: x.assignee?.id ?? null })), { title: addSubtask.trim(), status: "todo" }] }); setAddSubtask(""); }}>
              <Input value={addSubtask} onChange={(e) => setAddSubtask(e.target.value)} placeholder="Add subtask…" />
              <Button type="submit" variant="secondary" disabled={!addSubtask.trim()}><Plus className="h-4 w-4" />Add</Button>
            </form>
          </section>

          {/* Attachments */}
          <section className="card p-5">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-950"><Paperclip className="h-4 w-4 text-ink-400" />Attachments <Badge tone="gray">{attachmentFiles.length}</Badge></h2>
              <Button variant="secondary" size="sm" onClick={() => setAttachOpen(true)}><Plus className="h-4 w-4" />Attach file</Button>
            </div>
            {attachmentFiles.length === 0 ? <p className="mt-2 text-sm text-ink-400">No attachments. Attach company files you have access to.</p> : (
              <ul className="mt-3 space-y-1.5">
                {attachmentFiles.map((f) => (
                  <li key={f.id} className="flex items-center gap-2.5 rounded-lg border border-ink-100 px-3 py-2">
                    <FolderOpen className="h-4 w-4 shrink-0 text-ink-400" />
                    <span className="min-w-0 flex-1 truncate text-sm text-ink-800">{f.name}</span>
                    <span className="text-xs text-ink-400">{fileSize(f.size)}</span>
                    <Button variant="ghost" size="sm" onClick={() => void openAttachment(f)}><Download className="h-4 w-4" /></Button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Comments */}
          <section className="card p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-950"><MessageSquare className="h-4 w-4 text-ink-400" />Comments <Badge tone="gray">{comments.length}</Badge></h2>
            <div className="mt-4 space-y-4">
              {comments.map((c) => (
                <div key={c.id} className="flex gap-3">
                  <Avatar name={c.author.fullName} avatarUrl={c.author.avatarUrl} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px]"><span className="font-semibold text-ink-900">{c.author.fullName}</span> <span className="text-ink-400">· {timeAgo(c.createdAt)} · {fmtDateTime(c.createdAt)}</span></p>
                    <p className="mt-0.5 whitespace-pre-wrap text-sm leading-relaxed text-ink-700">{c.body}</p>
                  </div>
                </div>
              ))}
              {comments.length === 0 && <p className="text-sm text-ink-400">No comments yet. Start the discussion below.</p>}
            </div>
            {canComment ? (
              <form className="mt-5 border-t border-ink-100 pt-4" onSubmit={(e) => { e.preventDefault(); if (commentBody.trim()) commentMut.mutate(); }}>
                <div className="flex gap-3">
                  <Avatar name={user?.fullName ?? ""} avatarUrl={user?.avatarUrl} size="sm" />
                  <div className="flex-1">
                    <Textarea rows={3} value={commentBody} onChange={(e) => setCommentBody(e.target.value)} placeholder="Add a comment… Use @mention via the picker below." />
                    {showMentions && (
                      <div className="mt-2 max-w-sm"><UserMultiPicker value={mentionIds} onChange={setMentionIds} placeholder="Mention employees to notify…" /></div>
                    )}
                    <div className="mt-2 flex items-center gap-2">
                      <button type="button" className="text-[13px] font-medium text-brand-700 hover:underline" onClick={() => setShowMentions((v) => !v)}>@ Mention</button>
                      <span className="flex-1" />
                      <Button type="submit" size="sm" loading={commentMut.isPending} disabled={!commentBody.trim()}>Comment</Button>
                    </div>
                  </div>
                </div>
              </form>
            ) : <p className="mt-4 border-t border-ink-100 pt-3 text-sm text-ink-400">You don't have permission to comment on this task.</p>}
          </section>

          {/* Activity */}
          <section className="card p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-950"><History className="h-4 w-4 text-ink-400" />Activity</h2>
            <ul className="mt-3 space-y-2.5">
              {activity.map((a) => (
                <li key={a.id} className="flex items-center gap-2.5 text-sm text-ink-600">
                  {a.actor && <Avatar name={a.actor.fullName} avatarUrl={a.actor.avatarUrl} size="xs" />}
                  <span className="min-w-0 flex-1 truncate"><span className="font-medium text-ink-900">{a.actor?.fullName ?? "System"}</span> · {describeActivity(a)} </span>
                  <span className="shrink-0 text-xs text-ink-400">{timeAgo(a.createdAt)}</span>
                </li>
              ))}
              {activity.length === 0 && <li className="text-sm text-ink-400">No recorded activity.</li>}
            </ul>
          </section>
        </div>

        <aside className="space-y-4">
          <TaskMetaCard task={task} fullEdit={fullEdit} onPatch={(body) => patchMut.mutate(body)} pending={patchMut.isPending} dependencies={dependencies} />
        </aside>
      </div>

      <FileAttachPicker open={attachOpen} selected={selectedFiles} onToggle={(fid) => setSelectedFiles((prev) => prev.includes(fid) ? prev.filter((x) => x !== fid) : [...prev, fid])} onClose={() => setAttachOpen(false)} />
      {attachOpen && (
        <AttachConfirmBar count={selectedFiles.length} onCancel={() => { setAttachOpen(false); setSelectedFiles([]); }} onAttach={async () => {
          try {
            for (const fid of selectedFiles) await api.post(`/api/tasks/${task.id}/attachments`, { fileId: fid });
            toast("Attachments added.");
            setAttachOpen(false); setSelectedFiles([]); invalidate();
          } catch (e) { toast(errMessage(e), "error"); }
        }} />
      )}
      <ConfirmDialog open={confirmDelete} title="Delete this task?" message="The task will be removed from all views. This cannot be undone from the UI. Continue?" confirmLabel="Delete task" loading={deleteMut.isPending}
        onCancel={() => setConfirmDelete(false)} onConfirm={() => deleteMut.mutate()} />
    </div>
  );
}

function TitleInput({ task, patchMut, fullEdit }: { task: TaskItem; patchMut: { mutate: (b: Record<string, unknown>) => void; isPending: boolean }; fullEdit: boolean }) {
  const [value, setValue] = useState(task.title);
  const [editing, setEditing] = useState(false);
  if (!fullEdit) return task.title;
  if (!editing) return <button className="text-left hover:text-brand-700" onClick={() => { setValue(task.title); setEditing(true); }} title="Click to edit title">{task.title}</button>;
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (value.trim()) patchMut.mutate({ title: value.trim() }); setEditing(false); }}>
      <Input value={value} onChange={(e) => setValue(e.target.value)} autoFocus className="h-10 text-base" />
      <Button type="submit" size="sm">Save</Button>
      <Button type="button" variant="secondary" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
    </form>
  );
}

function AttachConfirmBar({ count, onAttach, onCancel }: { count: number; onAttach: () => void; onCancel: () => void }) {
  if (count === 0) return null;
  return (
    <div className="fixed bottom-4 left-1/2 z-[95] flex -translate-x-1/2 items-center gap-3 rounded-full border border-ink-200 bg-white py-2 pl-4 pr-2 shadow-xl">
      <span className="text-sm text-ink-700">{count} file(s) selected</span>
      <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
      <Button size="sm" onClick={onAttach}>Attach</Button>
    </div>
  );
}

function describeActivity(a: TaskActivityItem): string {
  const d = a.details ?? {};
  switch (a.action) {
    case "created": return "created the task";
    case "assigned": return "assigned the task";
    case "reassigned": return "reassigned the task";
    case "status_changed": return `changed status to ${titleCase(String(d.to ?? ""))}`;
    case "priority_changed": return `changed priority to ${titleCase(String(d.to ?? ""))}`;
    case "dueDate_changed": return "changed the due date";
    case "assignees_changed": return "updated assignees";
    case "comment_added": return "added a comment";
    case "attachment_added": return "attached a file";
    case "completed": return "completed the task";
    case "bulk_updated": return "bulk-updated the task";
    default: return titleCase(a.action.replace(/_/g, " "));
  }
}

function TaskMetaCard({ task, fullEdit, onPatch, pending, dependencies }: {
  task: TaskItem; fullEdit: boolean; onPatch: (b: Record<string, unknown>) => void; pending: boolean;
  dependencies: DetailData["dependencies"];
}) {
  const departments = useDepartments();
  const projects = useAllProjects();
  const [assigneeDraft, setAssigneeDraft] = useState<string[] | null>(null);
  const [recurrence, setRecurrence] = useState<string | null>(null);
  const assignees = assigneeDraft ?? task.assignees.map((a) => a.id);
  const dirty = assigneeDraft !== null && assigneeDraft.join(",") !== task.assignees.map((a) => a.id).join(",");
  void useQuery;
  return (
    <div className="card p-5">
      <h2 className="text-sm font-semibold text-ink-950">Details</h2>
      <dl className="mt-4 space-y-4 text-sm">
        <div>
          <dt className="label">Assignees</dt>
          <UserMultiPicker value={assignees} onChange={(ids) => setAssigneeDraft(ids)} placeholder="Search employees…" />
          {dirty && fullEdit && (
            <div className="mt-2 flex gap-2">
              <Button size="sm" loading={pending} onClick={() => { onPatch({ assigneeIds: assigneeDraft }); setAssigneeDraft(null); }}>Save assignees</Button>
              <Button size="sm" variant="secondary" onClick={() => setAssigneeDraft(null)}>Reset</Button>
            </div>
          )}
          {!dirty && task.assignees.length > 0 && (
            <ul className="mt-1 space-y-1">
              {task.assignees.map((a) => <li key={a.id} className="flex items-center gap-2 text-ink-700"><Avatar name={a.fullName} avatarUrl={a.avatarUrl} size="xs" />{summaryLabel(a)}</li>)}
            </ul>
          )}
        </div>
        <div>
          <dt className="label">Project</dt>
          <dd>{task.project ? <Link className="text-brand-700 hover:underline" to={`/projects/${task.project.id}`}>{task.project.name}</Link> : "—"}</dd>
          {fullEdit && (
            <Select value={task.project?.id ?? ""} className="mt-1.5" onChange={(e) => onPatch({ project: e.target.value || null })}>
              <option value="">No project</option>
              {(projects.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          )}
        </div>
        <div>
          <dt className="label">Department</dt>
          <dd className="text-ink-800">{deptName(task.department, departments.data)}</dd>
        </div>
        <div>
          <dt className="label">Created by</dt>
          <dd className="flex items-center gap-2 text-ink-800">
            {task.createdBy && <><Avatar name={task.createdBy.fullName} avatarUrl={task.createdBy.avatarUrl} size="xs" />{summaryLabel(task.createdBy)}</>}
          </dd>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><dt className="label">Starts</dt><dd className="text-ink-800">{fmtDate(task.startDate)}</dd></div>
          <div><dt className="label">Due</dt><dd className={task.overdue ? "font-semibold text-red-600" : "text-ink-800"}>{fmtDate(task.dueDate)}</dd></div>
        </div>
        <div><dt className="label">Estimated</dt><dd className="text-ink-800">{task.estimatedHours ? `${task.estimatedHours}h` : "—"}</dd></div>
        <div>
          <dt className="label">Recurrence</dt>
          {fullEdit ? (
            <Select value={recurrence ?? task.recurrence} onChange={(e) => { setRecurrence(e.target.value); onPatch({ recurrence: e.target.value }); }}>
              <option value="none">Does not repeat</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
            </Select>
          ) : <dd className="text-ink-800">{titleCase(task.recurrence)}</dd>}
        </div>
        {task.tags.length > 0 && (
          <div><dt className="label">Tags</dt><dd className="flex flex-wrap gap-1.5">{task.tags.map((t) => <Badge key={t} tone="gray">{t}</Badge>)}</dd></div>
        )}
        {dependencies.length > 0 && (
          <div>
            <dt className="label">Blocked by</dt>
            <dd className="space-y-1">{dependencies.map((d) => <Link key={d.id} to={`/tasks/${d.id}`} className="block truncate text-brand-700 hover:underline">{d.title} <span className="text-xs text-ink-400">({titleCase(d.status)})</span></Link>)}</dd>
          </div>
        )}
        <div><dt className="label">Created</dt><dd className="text-ink-500">{fmtDateTime(task.createdAt)}</dd></div>
      </dl>
    </div>
  );
}
