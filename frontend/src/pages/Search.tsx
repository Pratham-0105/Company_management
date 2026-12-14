import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { FileText, FolderOpen, Hash, ListChecks, Search, Users } from "lucide-react";
import { api } from "../lib/api";
import type { ChannelItem, FileItem, KnowledgeItem, ProjectItem, TaskItem, UserSummary } from "../lib/types";
import { fileSize, fmtDate, timeAgo, titleCase } from "../lib/utils";
import { Avatar, Badge, Button, EmptyState, LoadingRows, PageHeader } from "../components/ui";
import { TaskBadges } from "./Tasks";

interface SearchResults {
  query: string;
  employees: { id: string; fullName: string; email: string; avatarUrl: string; designation: string }[];
  departments: { id: string; name: string; code: string; description: string }[];
  projects: ProjectItem[];
  tasks: TaskItem[];
  channels: ChannelItem[];
  files: FileItem[];
  documents: KnowledgeItem[];
  messages: { id: string; body: string; sender: UserSummary; conversation: string | null; channel: string | null; createdAt: string }[];
}

export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const initial = params.get("q") ?? "";
  const [text, setText] = useState(initial);
  const q = initial.trim();
  const results = useQuery({
    queryKey: ["search", q],
    queryFn: () => api.get<SearchResults>(`/api/search?q=${encodeURIComponent(q)}`),
    enabled: q.length >= 2,
  });
  const data = results.data;
  const total = data ? data.employees.length + data.departments.length + data.projects.length + data.tasks.length + data.channels.length + data.files.length + data.documents.length + data.messages.length : 0;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const p = new URLSearchParams();
    if (text.trim()) p.set("q", text.trim());
    setParams(p);
  };

  return (
    <div>
      <PageHeader title="Search" subtitle="People, projects, tasks, channels, files, documents and your messages — filtered by your permissions." />
      <form onSubmit={submit} className="relative mb-6 max-w-xl">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-400" />
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Search the workspace…" className="input h-12 pl-11 text-base" />
      </form>

      {q.length < 2 ? (
        <div className="card"><EmptyState icon={<Search className="h-6 w-6" />} title="Type at least 2 characters" description="Results respect your access rights — private messages, files and projects you can't open will never appear here." /></div>
      ) : results.isLoading ? <LoadingRows rows={6} /> : results.isError ? (
        <EmptyState title="Search failed" description={(results.error as Error).message} action={<Button onClick={() => results.refetch()}>Retry</Button>} />
      ) : data && total === 0 ? (
        <div className="card"><EmptyState icon={<Search className="h-6 w-6" />} title={`No results for “${q}”`} description="Check spelling, or try fewer characters." /></div>
      ) : data && (
        <div className="space-y-6">
          {data.employees.length > 0 && (
            <Section title="People" icon={<Users className="h-4 w-4" />}>
              {data.employees.map((e) => (
                <button key={e.id} onClick={() => navigate("/team")} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-ink-50">
                  <Avatar name={e.fullName} avatarUrl={e.avatarUrl} size="sm" />
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-ink-900">{e.fullName}</span><span className="block truncate text-xs text-ink-400">{e.email}{e.designation ? ` · ${e.designation}` : ""}</span></span>
                </button>
              ))}
            </Section>
          )}
          {data.projects.length > 0 && (
            <Section title="Projects" icon={<FolderOpen className="h-4 w-4" />}>
              {data.projects.map((p) => (
                <Link key={p.id} to={`/projects/${p.id}`} className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-ink-50">
                  <span className="flex-1"><span className="block text-sm font-medium text-ink-900">{p.name} <span className="text-xs font-normal text-ink-400">{p.code}</span></span></span>
                  <Badge tone="gray">{titleCase(p.status)}</Badge>
                </Link>
              ))}
            </Section>
          )}
          {data.tasks.length > 0 && (
            <Section title="Tasks" icon={<ListChecks className="h-4 w-4" />}>
              {data.tasks.map((t) => (
                <Link key={t.id} to={`/tasks/${t.id}`} className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-ink-50">
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-ink-900">{t.title}</span><span className="block text-xs text-ink-400">{t.code} · due {fmtDate(t.dueDate)}</span></span>
                  <TaskBadges task={t} />
                </Link>
              ))}
            </Section>
          )}
          {data.channels.length > 0 && (
            <Section title="Channels" icon={<Hash className="h-4 w-4" />}>
              {data.channels.map((c) => (
                <Link key={c.id} to={`/messages?channel=${c.id}`} className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-ink-50">
                  <Hash className="h-4 w-4 text-ink-400" />
                  <span className="flex-1 text-sm font-medium text-ink-900">#{c.name}</span>
                  <Badge tone="gray">{titleCase(c.type)}</Badge>
                </Link>
              ))}
            </Section>
          )}
          {data.files.length > 0 && (
            <Section title="Files" icon={<FolderOpen className="h-4 w-4" />}>
              {data.files.map((f) => (
                <Link key={f.id} to={`/files?highlight=${f.id}`} className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-ink-50">
                  <FileText className="h-4 w-4 text-ink-400" />
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-ink-900">{f.name}</span><span className="block text-xs text-ink-400">{fileSize(f.size)} · by {f.uploadedBy?.fullName ?? "—"}</span></span>
                </Link>
              ))}
            </Section>
          )}
          {data.documents.length > 0 && (
            <Section title="Knowledge base" icon={<FileText className="h-4 w-4" />}>
              {data.documents.map((d) => (
                <Link key={d.id} to="/knowledge" className="block rounded-lg px-3 py-2 hover:bg-ink-50">
                  <span className="block text-sm font-medium text-ink-900">{d.title}</span>
                  <span className="block truncate text-xs text-ink-400">Edited {timeAgo(d.updatedAt)} · v{d.version}</span>
                </Link>
              ))}
            </Section>
          )}
          {data.messages.length > 0 && (
            <Section title="Messages (your conversations only)" icon={<Hash className="h-4 w-4" />}>
              {data.messages.map((m) => (
                <Link key={m.id} to={m.conversation ? `/messages?conversation=${m.conversation}` : `/messages?channel=${m.channel}`} className="flex items-start gap-2.5 rounded-lg px-3 py-2 hover:bg-ink-50">
                  <Avatar name={m.sender.fullName} avatarUrl={m.sender.avatarUrl} size="xs" className="mt-0.5" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium text-ink-900">{m.sender.fullName} <span className="font-normal text-ink-400">· {timeAgo(m.createdAt)}</span></span>
                    <span className="block truncate text-sm text-ink-600">{m.body}</span>
                  </span>
                </Link>
              ))}
            </Section>
          )}
          {data.departments.length > 0 && (
            <Section title="Departments" icon={<Users className="h-4 w-4" />}>
              {data.departments.map((d) => (
                <Link key={d.id} to="/team" className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-ink-50">
                  <span className="flex-1 text-sm font-medium text-ink-900">{d.name} <span className="font-normal text-ink-400">({d.code})</span></span>
                </Link>
              ))}
            </Section>
          )}
        </div>
      )}
    </div>
  );
}

function Section({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="card p-3">
      <h2 className="mb-1.5 flex items-center gap-2 px-2 pt-1 text-sm font-semibold text-ink-950"><span className="text-ink-400">{icon}</span>{title}</h2>
      <div className="space-y-0.5">{children}</div>
    </section>
  );
}
