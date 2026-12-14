import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, ChevronRight, Copy, Download, Eye, File as FileIcon, FileArchive, FileAudio, FileImage, FileText, FileSpreadsheet,
  FolderPlus, Folder as FolderIcon, HardDrive, History, Info, LayoutGrid, List, MoreHorizontal, Pencil, RotateCcw, Search,
  Share2, Trash2, Upload, X,
} from "lucide-react";
import { api, downloadFileObjectUrl, triggerDownload } from "../lib/api";
import { useAllProjects, useDepartments } from "../lib/hooks";
import { useAuth } from "../store/AuthContext";
import type { FileItem, FileVersion, FolderItem, Paged, ShareItem } from "../lib/types";
import { cn, errMessage, fileSize, fmtDateTime, titleCase } from "../lib/utils";
import { Badge, Button, ConfirmDialog, EmptyState, Field, Input, LoadingRows, Modal, PageHeader, ProgressBar, Select, Spinner, toast, useConfirm } from "../components/ui";
import { UserSelect } from "../components/pickers";

const fileIcon = (mime: string, name: string) => {
  if (mime.startsWith("image/")) return <FileImage className="h-5 w-5" />;
  if (mime.startsWith("audio/")) return <FileAudio className="h-5 w-5" />;
  if (mime.startsWith("video/")) return <FileIcon className="h-5 w-5" />;
  if (/zip|rar|7z|tar|gz/.test(mime) || /\.(zip|rar|7z|tar|gz)$/i.test(name)) return <FileArchive className="h-5 w-5" />;
  if (/spreadsheet|excel|csv/.test(mime)) return <FileSpreadsheet className="h-5 w-5" />;
  if (/pdf|document|text|presentation/.test(mime)) return <FileText className="h-5 w-5" />;
  return <FileIcon className="h-5 w-5" />;
};

interface StorageStats {
  provider: string; providerAvailable: boolean; usedBytes: number; quotaBytes: number; availableBytes: number | null;
  trashBytes: number; fileCount: number; folderCount: number;
  byType: Record<string, { bytes: number; count: number }>;
  byDepartment: { department: string; bytes: number; count: number }[];
  recentUploads: FileItem[]; largestFiles: FileItem[];
  uploadMaxMb: number;
}

export default function FilesPage() {
  const { user, hasPermission } = useAuth();
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const folderId = params.get("folder") || null;
  const projectParam = params.get("project") || null;
  const highlight = params.get("highlight") || null;
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("createdAt");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [trashView, setTrashView] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [infoFile, setInfoFile] = useState<FileItem | null>(null);
  const [shareFile, setShareFile] = useState<FileItem | null>(null);
  const [versionsFile, setVersionsFile] = useState<FileItem | null>(null);
  const [previewFile, setPreviewFile] = useState<FileItem | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ type: "file" | "folder"; id: string; name: string } | null>(null);
  const [moveTarget, setMoveTarget] = useState<{ file: FileItem; mode: "move" | "copy" } | null>(null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [crumbs, setCrumbs] = useState<FolderItem[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (params.get("upload") === "1") setUploadOpen(true); }, [params]);

  const navigateFolder = (id: string | null) => {
    const p = new URLSearchParams(params);
    if (id) p.set("folder", id); else p.delete("folder");
    p.delete("highlight");
    setParams(p);
  };

  // Breadcrumb chain
  useEffect(() => {
    let cancelled = false;
    if (!folderId) { setCrumbs([]); return; }
    (async () => {
      const chain: FolderItem[] = [];
      let cur: string | null = folderId;
      const seen = new Set<string>();
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        try {
          const d: { folder: FolderItem } = await api.get<{ folder: FolderItem }>(`/api/folders/${cur}/contents`);
          chain.unshift(d.folder);
          cur = d.folder.parent;
        } catch { break; }
      }
      if (!cancelled) setCrumbs(chain);
    })();
    return () => { cancelled = true; };
  }, [folderId]);

  const foldersQ = useQuery({
    queryKey: ["folders", folderId, trashView],
    queryFn: () => api.get<FolderItem[]>(trashView ? "/api/folders?trash=true" : `/api/folders?parent=${folderId ?? "root"}`),
    enabled: !search,
  });
  const filesQs = new URLSearchParams({ limit: "100", sort });
  if (trashView) filesQs.set("trash", "true");
  else if (folderId) filesQs.set("folderId", folderId);
  else filesQs.set("folderId", "root");
  if (projectParam && !folderId && !trashView) filesQs.set("project", projectParam);
  if (search.trim()) filesQs.set("search", search.trim());
  const filesQ = useQuery({
    queryKey: ["files", folderId, search, sort, trashView, projectParam],
    queryFn: () => api.get<FileItem[]>(`/api/files?${filesQs}`),
  });
  const storageQ = useQuery({
    queryKey: ["storage-dashboard"],
    queryFn: () => api.get<StorageStats>("/api/storage/dashboard"),
    enabled: hasPermission("storage.view"),
    staleTime: 30_000,
  });

  const invalidateFiles = () => {
    queryClient.invalidateQueries({ queryKey: ["files"] });
    queryClient.invalidateQueries({ queryKey: ["folders"] });
    queryClient.invalidateQueries({ queryKey: ["storage-dashboard"] });
    queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };

  const uploadFiles = async (files: FileList | File[]) => {
    const list = [...files];
    if (!list.length) return;
    let okCount = 0;
    for (const f of list) {
      const form = new FormData();
      form.append("file", f);
      if (folderId) form.append("folderId", folderId);
      if (projectParam) form.append("projectId", projectParam);
      try {
        await api.postForm("/api/files/upload", form);
        okCount++;
      } catch (e) {
        toast(`"${f.name}": ${errMessage(e)}`, "error");
      }
    }
    if (okCount) toast(okCount === 1 ? "File uploaded." : `${okCount} files uploaded.`);
    invalidateFiles();
  };

  const download = async (f: FileItem) => {
    try {
      const url = await downloadFileObjectUrl(f.id);
      triggerDownload(url, f.name);
    } catch (e) { toast(errMessage(e), "error"); }
  };

  const trashFile = async (f: FileItem) => {
    if (!(await confirm("Move to trash?", `"${f.name}" will move to trash. Company files are owned by the company and preserved here until purged by an authorized admin.`, "Move to trash"))) return;
    try { await api.del(`/api/files/${f.id}`); toast("Moved to trash."); invalidateFiles(); }
    catch (e) { toast(errMessage(e), "error"); }
  };
  const restoreFile = async (f: FileItem) => {
    try { await api.post(`/api/files/${f.id}/restore`); toast("File restored."); invalidateFiles(); }
    catch (e) { toast(errMessage(e), "error"); }
  };
  const purgeFile = async (f: FileItem) => {
    if (!(await confirm("Delete permanently?", `"${f.name}" and all its versions will be permanently deleted from company storage. This cannot be undone.`, "Delete permanently"))) return;
    try { await api.post(`/api/files/${f.id}/purge`); toast("File deleted permanently."); invalidateFiles(); }
    catch (e) { toast(errMessage(e), "error"); }
  };
  const trashFolder = async (f: FolderItem) => {
    if (!(await confirm("Move folder to trash?", `"${f.name}" will move to trash. Files inside are preserved.`, "Move to trash"))) return;
    try { await api.del(`/api/folders/${f.id}`); toast("Folder moved to trash."); invalidateFiles(); }
    catch (e) { toast(errMessage(e), "error"); }
  };
  const restoreFolder = async (f: FolderItem) => {
    try { await api.post(`/api/folders/${f.id}/restore`); toast("Folder restored."); invalidateFiles(); }
    catch (e) { toast(errMessage(e), "error"); }
  };

  const folders = foldersQ.data ?? [];
  const files = filesQ.data ?? [];
  const quotaPct = storageQ.data?.quotaBytes ? Math.min(100, Math.round((storageQ.data.usedBytes / storageQ.data.quotaBytes) * 100)) : 0;

  // Highlight: open info once when the highlighted file is in the list
  useEffect(() => {
    if (!highlight || infoFile) return;
    const f = files.find((x) => x.id === highlight);
    if (f) setInfoFile(f);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight, files.length]);

  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); if (hasPermission("files.upload")) void uploadFiles(e.dataTransfer.files); }}
      className="relative"
    >
      <PageHeader
        title={trashView ? "Trash" : projectParam ? "Project files" : "Company Files"}
        subtitle={trashView ? "Deleted files & folders — restore or permanently delete." : "Central, company-owned storage. Files stay with the company even when an employee leaves."}
        actions={(
          <>
            <div className="flex rounded-lg border border-ink-200 bg-white p-1">
              <button onClick={() => setViewMode("grid")} className={cn("rounded-md p-1.5", viewMode === "grid" ? "bg-ink-900 text-white" : "text-ink-500 hover:bg-ink-100")} title="Grid view"><LayoutGrid className="h-4 w-4" /></button>
              <button onClick={() => setViewMode("list")} className={cn("rounded-md p-1.5", viewMode === "list" ? "bg-ink-900 text-white" : "text-ink-500 hover:bg-ink-100")} title="List view"><List className="h-4 w-4" /></button>
            </div>
            <Button variant={trashView ? "primary" : "secondary"} onClick={() => setTrashView((v) => !v)}><Trash2 className="h-4 w-4" />{trashView ? "Back to files" : "Trash"}</Button>
            {!trashView && hasPermission("files.upload") && <Button variant="secondary" onClick={() => setNewFolderOpen(true)}><FolderPlus className="h-4 w-4" />New folder</Button>}
            {!trashView && hasPermission("files.upload") && <Button onClick={() => setUploadOpen(true)}><Upload className="h-4 w-4" />Upload</Button>}
          </>
        )}
      />

      {storageQ.data && hasPermission("storage.view") && (
        <div className="card mb-4 p-4">
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
            <div className="min-w-[220px] flex-1">
              <p className="flex items-center gap-2 text-sm font-medium text-ink-900"><HardDrive className="h-4 w-4 text-ink-400" />Storage ({storageQ.data.provider})</p>
              <ProgressBar value={quotaPct} className="mt-2" />
              <p className="mt-1.5 text-xs text-ink-500">
                {fileSize(storageQ.data.usedBytes)} used{storageQ.data.quotaBytes ? ` of ${fileSize(storageQ.data.quotaBytes)} (${quotaPct}%)` : " · no quota set"}
                {" · "}{storageQ.data.fileCount} files · {storageQ.data.folderCount} folders
                {storageQ.data.trashBytes > 0 && ` · trash ${fileSize(storageQ.data.trashBytes)}`}
              </p>
            </div>
            {!storageQ.data.providerAvailable && <Badge tone="red">Storage provider unavailable — uploads/downloads may fail</Badge>}
            <div className="hidden gap-6 text-xs text-ink-500 xl:flex">
              {Object.entries(storageQ.data.byType).slice(0, 4).map(([t, v]) => <span key={t}><b className="text-ink-800">{titleCase(t)}</b> {fileSize(v.bytes)}</span>)}
            </div>
            <Button variant="ghost" size="sm" onClick={() => { const p = new URLSearchParams(params); p.set("tab", "storage"); document.getElementById("storage-detail")?.scrollIntoView({ behavior: "smooth" }); }}>Details</Button>
          </div>
        </div>
      )}

      <div id="storage-detail" className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <nav className="flex flex-wrap items-center gap-1 text-sm text-ink-500">
          <button onClick={() => navigateFolder(null)} className="rounded-md px-2 py-1 font-medium hover:bg-ink-100 hover:text-ink-900">Company Workspace</button>
          {crumbs.map((c) => (
            <span key={c.id} className="flex items-center gap-1">
              <ChevronRight className="h-3.5 w-3.5 text-ink-300" />
              <button onClick={() => navigateFolder(c.id)} className={cn("rounded-md px-2 py-1 hover:bg-ink-100 hover:text-ink-900", c.id === folderId && "font-semibold text-ink-900")}>{c.name}</button>
            </span>
          ))}
          {trashView && <span className="flex items-center gap-1"><ChevronRight className="h-3.5 w-3.5 text-ink-300" /><span className="px-2 py-1 font-semibold text-ink-900">Trash</span></span>}
        </nav>
        <span className="flex-1" />
        <div className="relative sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search files…" className="input pl-9" />
        </div>
        <Select value={sort} onChange={(e) => setSort(e.target.value)} className="sm:w-40">
          <option value="createdAt">Newest first</option>
          <option value="name">Name A–Z</option>
          <option value="size">Largest first</option>
        </Select>
      </div>

      {projectParam && !trashView && (
        <p className="mb-3 rounded-lg border border-brand-100 bg-brand-50 px-3 py-2 text-[13px] text-brand-800">Showing files tagged to this project. Uploads from here will be tagged to the project.</p>
      )}

      {(foldersQ.isFetching || filesQ.isFetching) && (foldersQ.isLoading || filesQ.isLoading) ? (
        <LoadingRows rows={5} />
      ) : folders.length === 0 && files.length === 0 ? (
        <div className="card">
          <EmptyState icon={<FolderIcon className="h-6 w-6" />} title={search ? "No matching files" : trashView ? "Trash is empty" : "This folder is empty"}
            description={search ? "Try a different search." : trashView ? "Deleted files and folders appear here." : "Upload files or create a folder to get started. You can also drag & drop files here."}
            action={!trashView && hasPermission("files.upload") ? <Button onClick={() => setUploadOpen(true)}><Upload className="h-4 w-4" />Upload files</Button> : undefined} />
        </div>
      ) : (
        <div className={viewMode === "grid" ? "grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" : "card divide-y divide-ink-100 overflow-hidden"}>
          {folders.map((f) => viewMode === "grid" ? (
            <div key={f.id} className={cn("card group relative p-4", highlight === f.id && "ring-2 ring-brand-500")}>
              <button className="flex w-full flex-col items-center gap-2 text-center" onDoubleClick={() => !trashView && navigateFolder(f.id)} onClick={() => { if (!trashView) navigateFolder(f.id); }}>
                <FolderIcon className="h-10 w-10 text-amber-500" fill="#f59e0b22" />
                <span className="w-full truncate text-sm font-medium text-ink-900" title={f.name}>{f.name}</span>
                <span className="text-[11px] text-ink-400">{f.isSystem ? "System folder" : titleCase(f.visibility)}</span>
              </button>
              <ItemMenu id={`folder-${f.id}`} open={openMenu} setOpen={setOpenMenu}>
                {!trashView && <MenuBtn icon={<FolderIcon className="h-4 w-4" />} label="Open" onClick={() => navigateFolder(f.id)} />}
                {!trashView && <MenuBtn icon={<Pencil className="h-4 w-4" />} label="Rename" onClick={() => setRenameTarget({ type: "folder", id: f.id, name: f.name })} />}
                {trashView ? <MenuBtn icon={<RotateCcw className="h-4 w-4" />} label="Restore" onClick={() => void restoreFolder(f)} /> : <MenuBtn icon={<Trash2 className="h-4 w-4 text-red-500" />} label="Move to trash" danger onClick={() => void trashFolder(f)} />}
              </ItemMenu>
            </div>
          ) : (
            <div key={f.id} className="group relative flex items-center gap-3 px-4 py-3 hover:bg-ink-50">
              <FolderIcon className="h-6 w-6 shrink-0 text-amber-500" fill="#f59e0b22" />
              <button className="min-w-0 flex-1 text-left" onClick={() => !trashView && navigateFolder(f.id)} onDoubleClick={() => !trashView && navigateFolder(f.id)}>
                <span className="block truncate text-sm font-medium text-ink-900">{f.name}</span>
                <span className="block text-xs text-ink-400">{f.isSystem ? "System folder" : titleCase(f.visibility)} · {f.createdBy?.fullName ?? ""}</span>
              </button>
              <Badge tone="gray">Folder</Badge>
              <ItemMenu id={`folder-${f.id}`} open={openMenu} setOpen={setOpenMenu} inline>
                {!trashView && <MenuBtn icon={<Pencil className="h-4 w-4" />} label="Rename" onClick={() => setRenameTarget({ type: "folder", id: f.id, name: f.name })} />}
                {trashView ? <MenuBtn icon={<RotateCcw className="h-4 w-4" />} label="Restore" onClick={() => void restoreFolder(f)} /> : <MenuBtn icon={<Trash2 className="h-4 w-4 text-red-500" />} label="Move to trash" danger onClick={() => void trashFolder(f)} />}
              </ItemMenu>
            </div>
          ))}

          {files.map((f) => viewMode === "grid" ? (
            <div key={f.id} className={cn("card group relative p-4", highlight === f.id && "ring-2 ring-brand-500")}>
              <div className="flex flex-col items-center gap-2 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-ink-50 text-ink-500">{fileIcon(f.mimeType, f.name)}</span>
                <span className="w-full truncate text-sm font-medium text-ink-900" title={f.name}>{f.name}</span>
                <span className="text-[11px] text-ink-400">{fileSize(f.size)} · v{f.version}</span>
                <span className="w-full truncate text-[11px] text-ink-400">{f.uploadedBy?.fullName ?? ""}</span>
              </div>
              <ItemMenu id={`file-${f.id}`} open={openMenu} setOpen={setOpenMenu}>
                {!trashView && <MenuBtn icon={<Eye className="h-4 w-4" />} label="Preview" onClick={() => setPreviewFile(f)} />}
                {!trashView && <MenuBtn icon={<Download className="h-4 w-4" />} label="Download" onClick={() => void download(f)} />}
                {!trashView && <MenuBtn icon={<Info className="h-4 w-4" />} label="Details & versions" onClick={() => setInfoFile(f)} />}
                {!trashView && <MenuBtn icon={<Share2 className="h-4 w-4" />} label="Share" onClick={() => setShareFile(f)} />}
                {!trashView && <MenuBtn icon={<History className="h-4 w-4" />} label="Version history" onClick={() => setVersionsFile(f)} />}
                {!trashView && <MenuBtn icon={<Copy className="h-4 w-4" />} label="Copy to…" onClick={() => setMoveTarget({ file: f, mode: "copy" })} />}
                {!trashView && <MenuBtn icon={<FolderIcon className="h-4 w-4" />} label="Move to…" onClick={() => setMoveTarget({ file: f, mode: "move" })} />}
                {!trashView && <MenuBtn icon={<Pencil className="h-4 w-4" />} label="Rename" onClick={() => setRenameTarget({ type: "file", id: f.id, name: f.name })} />}
                {trashView ? (
                  <>
                    <MenuBtn icon={<RotateCcw className="h-4 w-4" />} label="Restore" onClick={() => void restoreFile(f)} />
                    <MenuBtn icon={<Trash2 className="h-4 w-4 text-red-600" />} label="Delete permanently" danger onClick={() => void purgeFile(f)} />
                  </>
                ) : <MenuBtn icon={<Trash2 className="h-4 w-4 text-red-500" />} label="Move to trash" danger onClick={() => void trashFile(f)} />}
              </ItemMenu>
            </div>
          ) : (
            <div key={f.id} className={cn("group relative flex items-center gap-3 px-4 py-3 hover:bg-ink-50", highlight === f.id && "bg-brand-50")}>
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-ink-50 text-ink-500">{fileIcon(f.mimeType, f.name)}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink-900">{f.name}</p>
                <p className="truncate text-xs text-ink-400">{f.uploadedBy?.fullName ?? ""} · {fmtDateTime(f.createdAt)} · v{f.version}</p>
              </div>
              <span className="hidden text-sm text-ink-500 sm:block">{fileSize(f.size)}</span>
              <Badge tone={f.visibility === "private" ? "amber" : f.visibility === "company" ? "blue" : "gray"}>{titleCase(f.visibility)}</Badge>
              <ItemMenu id={`file-${f.id}`} open={openMenu} setOpen={setOpenMenu} inline>
                {!trashView && <MenuBtn icon={<Eye className="h-4 w-4" />} label="Preview" onClick={() => setPreviewFile(f)} />}
                {!trashView && <MenuBtn icon={<Download className="h-4 w-4" />} label="Download" onClick={() => void download(f)} />}
                {!trashView && <MenuBtn icon={<Info className="h-4 w-4" />} label="Details & versions" onClick={() => setInfoFile(f)} />}
                {!trashView && <MenuBtn icon={<Share2 className="h-4 w-4" />} label="Share" onClick={() => setShareFile(f)} />}
                {!trashView && <MenuBtn icon={<Pencil className="h-4 w-4" />} label="Rename" onClick={() => setRenameTarget({ type: "file", id: f.id, name: f.name })} />}
                {trashView ? (
                  <>
                    <MenuBtn icon={<RotateCcw className="h-4 w-4" />} label="Restore" onClick={() => void restoreFile(f)} />
                    <MenuBtn icon={<Trash2 className="h-4 w-4 text-red-600" />} label="Delete permanently" danger onClick={() => void purgeFile(f)} />
                  </>
                ) : <MenuBtn icon={<Trash2 className="h-4 w-4 text-red-500" />} label="Move to trash" danger onClick={() => void trashFile(f)} />}
              </ItemMenu>
            </div>
          ))}
        </div>
      )}

      {storageQ.data && hasPermission("storage.view") && (
        <div className="mt-6 grid gap-4 lg:grid-cols-3">
          <div className="card p-4">
            <h3 className="mb-3 text-sm font-semibold text-ink-950">By department</h3>
            {storageQ.data.byDepartment.length === 0 ? <p className="text-sm text-ink-400">No department-tagged files.</p> : (
              <ul className="space-y-2">{storageQ.data.byDepartment.map((d) => (
                <li key={d.department} className="flex justify-between text-sm"><span className="text-ink-700">{d.department}</span><span className="text-ink-500">{fileSize(d.bytes)} · {d.count}</span></li>
              ))}</ul>
            )}
          </div>
          <div className="card p-4">
            <h3 className="mb-3 text-sm font-semibold text-ink-950">Largest files</h3>
            <ul className="space-y-2">{storageQ.data.largestFiles.map((f) => (
              <li key={f.id} className="flex justify-between gap-2 text-sm"><button className="truncate text-ink-700 hover:text-brand-700 hover:underline" onClick={() => void download(f)}>{f.name}</button><span className="shrink-0 text-ink-500">{fileSize(f.size)}</span></li>
            ))}{storageQ.data.largestFiles.length === 0 && <li className="text-sm text-ink-400">No files yet.</li>}</ul>
          </div>
          <div className="card p-4">
            <h3 className="mb-3 text-sm font-semibold text-ink-950">Recent uploads</h3>
            <ul className="space-y-2">{storageQ.data.recentUploads.map((f) => (
              <li key={f.id} className="flex justify-between gap-2 text-sm"><button className="truncate text-ink-700 hover:text-brand-700 hover:underline" onClick={() => void download(f)}>{f.name}</button><span className="shrink-0 text-xs text-ink-400">{fmtDateTime(f.createdAt)}</span></li>
            ))}{storageQ.data.recentUploads.length === 0 && <li className="text-sm text-ink-400">No uploads yet.</li>}</ul>
          </div>
        </div>
      )}

      {dragOver && (
        <div className="pointer-events-none fixed inset-0 z-[85] flex items-center justify-center bg-brand-600/10">
          <div className="rounded-2xl border-2 border-dashed border-brand-500 bg-white px-10 py-8 text-center shadow-xl">
            <Upload className="mx-auto h-8 w-8 text-brand-600" />
            <p className="mt-2 font-semibold text-ink-900">Drop to upload</p>
            <p className="text-sm text-ink-500">Files become company-owned on upload.</p>
          </div>
        </div>
      )}

      <UploadModal open={uploadOpen} onClose={() => setUploadOpen(false)} onFiles={(fs) => void uploadFiles(fs)} maxMb={storageQ.data?.uploadMaxMb} folderName={crumbs[crumbs.length - 1]?.name} />
      <NewFolderModal open={newFolderOpen} onClose={() => setNewFolderOpen(false)} parentId={folderId} projectId={projectParam} onDone={invalidateFiles} />
      {infoFile && <FileInfoModal file={infoFile} onClose={() => setInfoFile(null)} onOpenVersions={() => { setVersionsFile(infoFile); setInfoFile(null); }} onOpenShare={() => { setShareFile(infoFile); setInfoFile(null); }} highlightClear={() => { const p = new URLSearchParams(params); p.delete("highlight"); setParams(p); }} />}
      {shareFile && <ShareModal file={shareFile} onClose={() => setShareFile(null)} />}
      {versionsFile && <VersionsModal file={versionsFile} onClose={() => setVersionsFile(null)} onChanged={invalidateFiles} />}
      {previewFile && <PreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />}
      {renameTarget && <RenameModal target={renameTarget} onClose={() => setRenameTarget(null)} onDone={invalidateFiles} />}
      {moveTarget && <MoveCopyModal target={moveTarget} onClose={() => setMoveTarget(null)} onDone={invalidateFiles} />}
      <input ref={fileInputRef} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files) void uploadFiles(e.target.files); e.target.value = ""; }} />
      {dialog}
      <span className="hidden">{user?.id}</span>
    </div>
  );
}

function ItemMenu({ id, open, setOpen, children, inline }: { id: string; open: string | null; setOpen: (v: string | null) => void; children: React.ReactNode; inline?: boolean }) {
  const isOpen = open === id;
  return (
    <div className={inline ? "relative shrink-0" : "absolute right-2 top-2"}>
      <button className="rounded-lg p-1.5 text-ink-400 opacity-0 hover:bg-ink-100 hover:text-ink-700 group-hover:opacity-100 focus:opacity-100" style={{ opacity: isOpen ? 1 : undefined }} onClick={(e) => { e.stopPropagation(); setOpen(isOpen ? null : id); }} aria-label="File actions">
        <MoreHorizontal className="h-5 w-5" />
      </button>
      {isOpen && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setOpen(null)} />
          <div className="absolute right-0 top-full z-30 mt-1 w-52 overflow-hidden rounded-xl border border-ink-200 bg-white py-1 shadow-xl">
            {children}
          </div>
        </>
      )}
    </div>
  );
}
function MenuBtn({ icon, label, onClick, danger }: { icon: React.ReactNode; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button onClick={(e) => { e.stopPropagation(); onClick(); }} className={cn("flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm hover:bg-ink-50", danger ? "text-red-600" : "text-ink-700")}>
      <span className="text-ink-400 [&>*]:text-inherit">{icon}</span>{label}
    </button>
  );
}

function UploadModal({ open, onClose, onFiles, maxMb, folderName }: { open: boolean; onClose: () => void; onFiles: (f: FileList | File[]) => void; maxMb?: number; folderName?: string }) {
  const [drag, setDrag] = useState(false);
  const [picked, setPicked] = useState<File[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const add = (fs: FileList | File[]) => setPicked((prev) => [...prev, ...[...fs]]);
  return (
    <Modal open={open} onClose={onClose} title="Upload files">
      <div
        className={cn("rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors", drag ? "border-brand-500 bg-brand-50" : "border-ink-200")}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}
      >
        <Upload className="mx-auto h-8 w-8 text-ink-400" />
        <p className="mt-2 text-sm font-medium text-ink-800">Drag & drop files here, or</p>
        <Button variant="secondary" size="sm" className="mt-2" onClick={() => inputRef.current?.click()}>Browse files</Button>
        <p className="mt-3 text-xs text-ink-400">Max {maxMb ?? 25} MB per file · Executables blocked · Uploads become company-owned{folderName ? ` · into “${folderName}”` : ""}.</p>
        <input ref={inputRef} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ""; }} />
      </div>
      {picked.length > 0 && (
        <div className="mt-4 space-y-1.5">
          {picked.map((f, i) => (
            <div key={`${f.name}-${i}`} className="flex items-center gap-2 rounded-lg bg-ink-50 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate font-medium text-ink-800">{f.name}</span>
              <span className="text-xs text-ink-400">{fileSize(f.size)}</span>
              <button onClick={() => setPicked((prev) => prev.filter((_, j) => j !== i))} aria-label="Remove"><X className="h-4 w-4 text-ink-400 hover:text-red-600" /></button>
            </div>
          ))}
        </div>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button disabled={picked.length === 0} onClick={() => { onFiles(picked); setPicked([]); onClose(); }}><Upload className="h-4 w-4" />Upload {picked.length > 0 && `(${picked.length})`}</Button>
      </div>
    </Modal>
  );
}

function NewFolderModal({ open, onClose, parentId, projectId, onDone }: { open: boolean; onClose: () => void; parentId: string | null; projectId: string | null; onDone: () => void }) {
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState("company");
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      await api.post("/api/folders", { name: name.trim(), parentId: parentId ?? undefined, projectId: projectId ?? undefined, visibility });
      toast("Folder created."); setName(""); onClose(); onDone();
    } catch (e) { toast(errMessage(e), "error"); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="New folder">
      <div className="space-y-4">
        <Field label="Folder name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Q1 Reports" autoFocus onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) void create(); }} /></Field>
        <Field label="Who can access"><Select value={visibility} onChange={(e) => setVisibility(e.target.value)}>
          <option value="company">All employees</option><option value="department">Department members</option><option value="project">Project members</option><option value="private">Only me (for now)</option>
        </Select></Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!name.trim()} loading={busy} onClick={() => void create()}>Create folder</Button>
        </div>
      </div>
    </Modal>
  );
}

function FileInfoModal({ file, onClose, onOpenVersions, onOpenShare, highlightClear }: { file: FileItem; onClose: () => void; onOpenVersions: () => void; onOpenShare: () => void; highlightClear: () => void }) {
  const close = () => { highlightClear(); onClose(); };
  return (
    <Modal open onClose={close} title="File details">
      <div className="flex items-start gap-4">
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-ink-50 text-ink-500">{fileIcon(file.mimeType, file.name)}</span>
        <div className="min-w-0">
          <p className="break-all font-semibold text-ink-950">{file.name}</p>
          <p className="text-sm text-ink-500">{file.mimeType} · {fileSize(file.size)}</p>
        </div>
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <Meta label="Uploaded by" value={file.uploadedBy?.fullName ?? "—"} />
        <Meta label="Uploaded" value={fmtDateTime(file.createdAt)} />
        <Meta label="Current version" value={`v${file.version}`} />
        <Meta label="Visibility" value={titleCase(file.visibility)} />
        <Meta label="Folder" value={typeof file.folder === "object" && file.folder ? (file.folder as any).name ?? "Root" : "Root"} />
        <Meta label="Storage" value={titleCase(file.storageProvider ?? "local")} />
        <Meta label="Department" value={typeof file.department === "object" && file.department ? file.department.name : "—"} />
        <Meta label="Project" value={typeof file.project === "object" && file.project ? file.project.name : "—"} />
      </dl>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onOpenShare}><Share2 className="h-4 w-4" />Sharing</Button>
        <Button variant="secondary" onClick={onOpenVersions}><History className="h-4 w-4" />Versions</Button>
        <Button onClick={async () => { try { const u = await downloadFileObjectUrl(file.id); triggerDownload(u, file.name); } catch (e) { toast(errMessage(e), "error"); } }}><Download className="h-4 w-4" />Download</Button>
      </div>
    </Modal>
  );
}
function Meta({ label, value }: { label: string; value: string }) {
  return <div><dt className="text-xs font-medium text-ink-400">{label}</dt><dd className="mt-0.5 text-ink-800">{value}</dd></div>;
}

function ShareModal({ file, onClose }: { file: FileItem; onClose: () => void }) {
  const queryClient = useQueryClient();
  const departments = useDepartments();
  const projects = useAllProjects(50);
  const [granteeType, setGranteeType] = useState<"user" | "department" | "project" | "company">("user");
  const [userId, setUserId] = useState("");
  const [deptId, setDeptId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [access, setAccess] = useState("view");
  const [expires, setExpires] = useState("");
  const [busy, setBusy] = useState(false);
  const sharesQ = useQuery({ queryKey: ["shares", file.id], queryFn: () => api.get<ShareItem[]>(`/api/files/${file.id}/shares`) });
  const granteeId = granteeType === "user" ? userId : granteeType === "department" ? deptId : granteeType === "project" ? projectId : null;
  const share = async () => {
    setBusy(true);
    try {
      await api.post(`/api/files/${file.id}/share`, { granteeType, granteeId: granteeId || undefined, access, expiresAt: expires || undefined });
      toast("File shared."); queryClient.invalidateQueries({ queryKey: ["shares", file.id] });
    } catch (e) { toast(errMessage(e), "error"); } finally { setBusy(false); }
  };
  const revoke = async (sid: string) => {
    try { await api.del(`/api/files/${file.id}/shares/${sid}`); toast("Access revoked."); queryClient.invalidateQueries({ queryKey: ["shares", file.id] }); }
    catch (e) { toast(errMessage(e), "error"); }
  };
  const granteeLabel = (s: ShareItem) => {
    if (s.granteeType === "company") return "All employees";
    if (s.granteeType === "department") return departments.data?.find((d) => d.id === s.grantee)?.name ?? "Department";
    if (s.granteeType === "project") return projects.data?.items.find((p) => p.id === s.grantee)?.name ?? "Project";
    return s.grantee?.slice(0, 8) ?? "User";
  };
  return (
    <Modal open onClose={onClose} title={`Share “${file.name}”`} wide>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Share with">
            <Select value={granteeType} onChange={(e) => setGranteeType(e.target.value as typeof granteeType)}>
              <option value="user">Employee</option><option value="department">Department</option><option value="project">Project members</option><option value="company">All employees</option>
            </Select>
          </Field>
          <Field label="Access">
            <Select value={access} onChange={(e) => setAccess(e.target.value)}>
              <option value="view">View / preview</option><option value="download">View + download</option><option value="edit">Edit & new versions</option><option value="delete">Full (incl. delete)</option>
            </Select>
          </Field>
          <Field label="Expires (optional)"><Input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></Field>
        </div>
        {granteeType === "user" && <Field label="Employee"><UserSelect value={userId} onChange={setUserId} placeholder="Pick employee" /></Field>}
        {granteeType === "department" && <Field label="Department"><Select value={deptId} onChange={(e) => setDeptId(e.target.value)}><option value="">Select…</option>{(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>}
        {granteeType === "project" && <Field label="Project"><Select value={projectId} onChange={(e) => setProjectId(e.target.value)}><option value="">Select…</option>{(projects.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>}
        <Button disabled={(granteeType !== "company" && !granteeId) || busy} loading={busy} onClick={() => void share()}><Share2 className="h-4 w-4" />Share file</Button>
        <div>
          <p className="label">Current access</p>
          {sharesQ.isLoading ? <Spinner /> : (sharesQ.data ?? []).length === 0 ? <p className="text-sm text-ink-400">No explicit shares. Access follows the file's visibility ({titleCase(file.visibility)}).</p> : (
            <ul className="space-y-1.5">
              {(sharesQ.data ?? []).map((s) => (
                <li key={s.id} className="flex items-center gap-2 rounded-lg bg-ink-50 px-3 py-2 text-sm">
                  <span className="flex-1"><b className="font-medium text-ink-900">{granteeLabel(s)}</b> <span className="text-ink-500">· {s.access}{s.expiresAt ? ` · until ${fmtDateTime(s.expiresAt)}` : ""}</span></span>
                  <button className="text-xs font-medium text-red-600 hover:underline" onClick={() => void revoke(s.id)}>Revoke</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  );
}

function VersionsModal({ file, onClose, onChanged }: { file: FileItem; onClose: () => void; onChanged: () => void }) {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const detailQ = useQuery({ queryKey: ["file", file.id], queryFn: () => api.get<{ file: FileItem; versions: FileVersion[] }>(`/api/files/${file.id}`) });
  const uploadVersion = async (fs: FileList | null) => {
    const f = fs?.[0];
    if (!f) return;
    setBusy(true);
    const form = new FormData();
    form.append("file", f);
    try {
      await api.postForm(`/api/files/${file.id}/versions`, form);
      toast("New version uploaded. Previous versions are preserved.");
      queryClient.invalidateQueries({ queryKey: ["file", file.id] });
      onChanged();
    } catch (e) { toast(errMessage(e), "error"); } finally { setBusy(false); }
  };
  const restore = async (v: number) => {
    try { await api.post(`/api/files/${file.id}/versions/${v}/restore`); toast(`Restored version ${v} as a new current version.`); queryClient.invalidateQueries({ queryKey: ["file", file.id] }); onChanged(); }
    catch (e) { toast(errMessage(e), "error"); }
  };
  return (
    <Modal open onClose={onClose} title={`Versions — ${file.name}`} wide>
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-ink-500">Current version is <b className="text-ink-900">v{file.version}</b>. Uploading never overwrites history.</p>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => inputRef.current?.click()}><Upload className="h-4 w-4" />Upload new version</Button>
        <input ref={inputRef} type="file" className="hidden" onChange={(e) => { void uploadVersion(e.target.files); e.target.value = ""; }} />
      </div>
      <div className="mt-4 space-y-2">
        {detailQ.isLoading ? <Spinner /> : (detailQ.data?.versions ?? []).map((v) => (
          <div key={v.id} className={cn("flex items-center gap-3 rounded-xl border px-4 py-3", v.version === file.version ? "border-brand-200 bg-brand-50/60" : "border-ink-100")}>
            <Badge tone={v.version === file.version ? "blue" : "gray"}>v{v.version}{v.version === file.version ? " · current" : ""}</Badge>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm text-ink-800">{v.uploadedBy.fullName} · {fmtDateTime(v.createdAt)}</p>
              <p className="text-xs text-ink-400">{fileSize(v.size)}{v.note ? ` · ${v.note}` : ""}</p>
            </div>
            {v.version !== file.version && <Button variant="secondary" size="sm" onClick={() => void restore(v.version)}><RotateCcw className="h-4 w-4" />Restore</Button>}
          </div>
        ))}
        {!detailQ.isLoading && (detailQ.data?.versions ?? []).length === 0 && <p className="py-4 text-center text-sm text-ink-400">No versions recorded.</p>}
      </div>
    </Modal>
  );
}

function PreviewModal({ file, onClose }: { file: FileItem; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    let created: string | null = null;
    (async () => {
      try {
        created = await downloadFileObjectUrl(file.id, true);
        if (alive) setUrl(created);
      } catch (e) { if (alive) setError(errMessage(e)); }
    })();
    return () => { alive = false; if (created) URL.revokeObjectURL(created); };
  }, [file.id]);
  const isImage = file.mimeType.startsWith("image/");
  const isPdf = file.mimeType.includes("pdf");
  const isText = file.mimeType.startsWith("text/") || file.mimeType.includes("json") || file.mimeType.includes("xml");
  const isMedia = file.mimeType.startsWith("video/") || file.mimeType.startsWith("audio/");
  return (
    <Modal open onClose={onClose} title={file.name} wide>
      {!url && !error && <div className="flex justify-center py-10"><Spinner /></div>}
      {error && <p className="py-6 text-center text-sm text-red-600">{error}</p>}
      {url && isImage && <img src={url} alt={file.name} className="mx-auto max-h-[65vh] rounded-xl object-contain" />}
      {url && isPdf && <iframe src={url} title={file.name} className="h-[65vh] w-full rounded-xl border border-ink-200" />}
      {url && isMedia && (file.mimeType.startsWith("video/") ? <video src={url} controls className="max-h-[65vh] w-full rounded-xl bg-black" /> : <audio src={url} controls className="w-full" />)}
      {url && isText && <iframe src={url} title={file.name} className="h-[55vh] w-full rounded-xl border border-ink-200 bg-white" />}
      {url && !isImage && !isPdf && !isText && !isMedia && (
        <div className="py-6 text-center">
          <p className="text-sm text-ink-500">Preview isn't available for this file type ({file.mimeType}).</p>
          <Button className="mt-3" onClick={async () => { try { const u = await downloadFileObjectUrl(file.id); triggerDownload(u, file.name); } catch (e) { toast(errMessage(e), "error"); } }}><Download className="h-4 w-4" />Download file</Button>
        </div>
      )}
    </Modal>
  );
}

function RenameModal({ target, onClose, onDone }: { target: { type: "file" | "folder"; id: string; name: string }; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(target.name);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      if (target.type === "file") await api.patch(`/api/files/${target.id}`, { name: name.trim() });
      else await api.patch(`/api/folders/${target.id}`, { name: name.trim() });
      toast("Renamed."); onClose(); onDone();
    } catch (e) { toast(errMessage(e), "error"); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Rename ${target.type}`}>
      <Field label="New name"><Input value={name} onChange={(e) => setName(e.target.value)} autoFocus onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) void save(); }} /></Field>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button disabled={!name.trim()} loading={busy} onClick={() => void save()}>Rename</Button>
      </div>
    </Modal>
  );
}

interface FlatFolder { id: string; label: string }
function useFolderTree() {
  return useQuery({
    queryKey: ["folder-tree"],
    queryFn: async (): Promise<FlatFolder[]> => {
      const out: FlatFolder[] = [{ id: "", label: "Company Workspace (root)" }];
      const walk = async (parent: string, prefix: string) => {
        try {
          const d = await api.get<{ folders: FolderItem[] }>(parent ? `/api/folders/${parent}/contents` : "/api/folders?parent=root");
          const list = parent ? d.folders : (d as unknown as FolderItem[]);
          for (const f of list) {
            out.push({ id: f.id, label: `${prefix}${f.name}` });
            await walk(f.id, `${prefix}${f.name} / `);
          }
        } catch { /* inaccessible branch */ }
      };
      // Root listing returns FolderItem[] directly; contents endpoint returns {folders}
      try {
        const roots = await api.get<FolderItem[]>("/api/folders?parent=root");
        for (const f of roots) {
          out.push({ id: f.id, label: f.name });
          await walk(f.id, `${f.name} / `);
        }
      } catch { /* ignore */ }
      return out;
    },
    staleTime: 30_000,
  });
}

function MoveCopyModal({ target, onClose, onDone }: { target: { file: FileItem; mode: "move" | "copy" }; onClose: () => void; onDone: () => void }) {
  const tree = useFolderTree();
  const [dest, setDest] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      if (target.mode === "copy") {
        await api.post(`/api/files/${target.file.id}/copy`, { folderId: dest || undefined });
        toast("File copied.");
      } else {
        await api.patch(`/api/files/${target.file.id}`, { folderId: dest || null });
        toast("File moved.");
      }
      onClose(); onDone();
    } catch (e) { toast(errMessage(e), "error"); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`${target.mode === "copy" ? "Copy" : "Move"} “${target.file.name}”`}>
      <Field label="Destination folder" hint={target.mode === "copy" ? "A copy will be created in this folder." : "The file will appear in this folder for everyone with access."}>
        <Select value={dest} onChange={(e) => setDest(e.target.value)} disabled={tree.isLoading}>
          {(tree.data ?? []).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
        </Select>
      </Field>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button loading={busy} onClick={() => void submit()}>{target.mode === "copy" ? "Copy file" : "Move file"}</Button>
      </div>
      {tree.isLoading && <div className="mt-3 flex justify-center"><Spinner /></div>}
    </Modal>
  );
}
