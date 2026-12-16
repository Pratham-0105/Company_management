import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CheckCheck, Download, FileArchive, FileImage, FileSpreadsheet, FileText, Hash, Lock, Paperclip, Pencil, Pin, Plus, Reply, Search, SendHorizonal, Settings2, Smile, Trash2, UserPlus, X } from "lucide-react";
import { api, downloadFileObjectUrl, triggerDownload } from "../lib/api";
import { getSocket } from "../lib/socket";
import { useDepartments } from "../lib/hooks";
import { useAuth } from "../store/AuthContext";
import type { ChannelItem, ConversationItem, FileItem, MessageItem } from "../lib/types";
import { cn, errMessage, fileSize, fmtTime, titleCase } from "../lib/utils";
import { Avatar, Badge, Button, EmptyState, Field, Input, Modal, Select, Spinner, Textarea, toast, useConfirm } from "../components/ui";
import { FileAttachPicker, UserMultiPicker, UserSelect, summaryLabel } from "../components/pickers";

type Selection = { kind: "conversation" | "channel"; id: string } | null;
const EMOJIS = ["👍", "❤️", "😂", "🎉", "👀", "✅", "🔥", "🙏"];

export default function MessagesPage() {
  const { user, hasPermission } = useAuth();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();

  const tabFromUrl = params.get("tab") === "channels" ? "channels" : "conversations";
  const [panelTab, setPanelTab] = useState<"conversations" | "channels">(tabFromUrl);
  useEffect(() => setPanelTab(tabFromUrl), [tabFromUrl]);

  const selection: Selection = useMemo(() => {
    if (params.get("conversation")) return { kind: "conversation", id: params.get("conversation")! };
    if (params.get("channel")) return { kind: "channel", id: params.get("channel")! };
    return null;
  }, [params]);

  const conversationsQ = useQuery({ queryKey: ["conversations"], queryFn: () => api.get<ConversationItem[]>("/api/conversations") });
  const channelsQ = useQuery({ queryKey: ["channels"], queryFn: () => api.get<ChannelItem[]>("/api/channels") });
  const conversations = conversationsQ.data ?? [];
  const channels = channelsQ.data ?? [];

  const select = (sel: Selection) => {
    const p = new URLSearchParams();
    if (sel?.kind === "conversation") p.set("conversation", sel.id);
    if (sel?.kind === "channel") { p.set("channel", sel.id); p.set("tab", "channels"); }
    else if (panelTab === "channels") p.set("tab", "channels");
    setParams(p);
  };

  // Auto-select first DM on desktop
  useEffect(() => {
    if (selection || conversations.length === 0) return;
    if (window.innerWidth >= 768) select({ kind: "conversation", id: conversations[0].id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversations.length]);

  const selectedConversation = selection?.kind === "conversation" ? conversations.find((c) => c.id === selection.id) : undefined;
  const selectedChannel = selection?.kind === "channel" ? channels.find((c) => c.id === selection.id) : undefined;

  // Socket: invalidate chat queries on new/updated/deleted messages (rooms joined in ChatWindow)
  useEffect(() => {
    const socket = getSocket();
    const inv = (_payload?: unknown, ack?: unknown) => {
      if (typeof ack === "function") (ack as (v: unknown) => void)({ ok: true });
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
      queryClient.invalidateQueries({ queryKey: ["channels"] });
      if (selection) queryClient.invalidateQueries({ queryKey: ["messages", selection.kind, selection.id] });
    };
    socket.on("message:new", inv);
    socket.on("message:updated", inv);
    socket.on("message:deleted", inv);
    socket.on("message:read", inv);
    socket.on("message:delivered", inv);
    return () => { socket.off("message:new", inv); socket.off("message:updated", inv); socket.off("message:deleted", inv); socket.off("message:read", inv); socket.off("message:delivered", inv); };
  }, [selection?.kind, selection?.id, queryClient]);

  const createDmMut = useMutation({
    mutationFn: (userId: string) => api.post<{ conversation: ConversationItem }>("/api/conversations", { type: "dm", userId }),
    onSuccess: (d) => { queryClient.invalidateQueries({ queryKey: ["conversations"] }); select({ kind: "conversation", id: d.conversation.id }); },
    onError: (e) => toast(errMessage(e), "error"),
  });

  return (
    <div className="card flex h-[calc(100dvh-265px)] min-h-0 overflow-hidden lg:h-[calc(100vh-170px)] lg:min-h-[480px]">
      {/* Left panel */}
      <aside className={cn("w-full shrink-0 flex-col border-r border-ink-100 md:flex md:w-[320px]", selection ? "hidden md:flex" : "flex")}>
        <div className="flex items-center gap-2 border-b border-ink-100 p-3">
          <div className="flex flex-1 rounded-lg bg-ink-100 p-1">
            <button onClick={() => { setPanelTab("conversations"); const p = new URLSearchParams(params); p.delete("tab"); p.delete("channel"); setParams(p); }} className={cn("flex-1 rounded-md py-1.5 text-[13px] font-medium", panelTab === "conversations" ? "bg-white shadow-sm text-ink-900" : "text-ink-500")}>Direct & groups</button>
            <button onClick={() => { setPanelTab("channels"); const p = new URLSearchParams(params); p.set("tab", "channels"); p.delete("conversation"); setParams(p); }} className={cn("flex-1 rounded-md py-1.5 text-[13px] font-medium", panelTab === "channels" ? "bg-white shadow-sm text-ink-900" : "text-ink-500")}>Channels</button>
          </div>
          <NewButton kind={panelTab} onDm={(uid) => createDmMut.mutate(uid)} onCreatedGroup={(id) => select({ kind: "conversation", id })} onCreatedChannel={(id) => select({ kind: "channel", id })} />
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {panelTab === "conversations" ? (
            conversationsQ.isLoading ? <ListSkeleton /> : conversations.length === 0 ? (
              <EmptyState title="No conversations" description="Start a DM with a teammate using the + button." />
            ) : (
              <ul className="space-y-0.5">
                {conversations.map((c) => {
                  const title = c.type === "dm" ? (c.otherUser?.fullName ?? "DM") : c.name || "Group";
                  const active = selection?.kind === "conversation" && selection.id === c.id;
                  return (
                    <li key={c.id}>
                      <button onClick={() => select({ kind: "conversation", id: c.id })} className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left", active ? "bg-brand-50" : "hover:bg-ink-50")}>
                        <Avatar name={title} avatarUrl={c.type === "dm" ? c.otherUser?.avatarUrl : undefined} size="sm" />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className={cn("truncate text-sm", c.unreadCount ? "font-semibold text-ink-950" : "font-medium text-ink-800")}>{title}</span>
                            {c.type === "group" && <Badge tone="gray">group</Badge>}
                          </span>
                          <span className="block truncate text-xs text-ink-400">{c.lastMessage?.body || "No messages yet"}</span>
                        </span>
                        {c.unreadCount > 0 && <span className="rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-bold text-white">{c.unreadCount}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )
          ) : (
            channelsQ.isLoading ? <ListSkeleton /> : channels.length === 0 ? (
              <EmptyState title="No channels" description="Create a channel for a topic, department or project." />
            ) : (
              <ul className="space-y-0.5">
                {channels.map((ch) => {
                  const active = selection?.kind === "channel" && selection.id === ch.id;
                  return (
                    <li key={ch.id}>
                      <button onClick={() => select({ kind: "channel", id: ch.id })} className={cn("flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left", active ? "bg-brand-50" : "hover:bg-ink-50")}>
                        <span className="text-ink-400">{ch.type === "private" ? <Lock className="h-4 w-4" /> : <Hash className="h-4 w-4" />}</span>
                        <span className="min-w-0 flex-1">
                          <span className={cn("block truncate text-sm", ch.unreadCount ? "font-semibold text-ink-950" : "font-medium text-ink-800")}>{ch.name}</span>
                          <span className="block truncate text-xs text-ink-400">{titleCase(ch.type)} · {ch.memberCount} members</span>
                        </span>
                        {ch.unreadCount > 0 && <span className="rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-bold text-white">{ch.unreadCount}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )
          )}
        </div>
        <div className="border-t border-ink-100 px-4 py-2.5 text-[11px] text-ink-400">Conversations are visible only to their members.</div>
      </aside>

      {/* Chat area */}
      <section className={cn("min-w-0 flex-1 flex-col", selection ? "flex" : "hidden md:flex")}>
        {selection ? (
          <ChatWindow
            key={`${selection.kind}-${selection.id}`}
            selection={selection}
            conversation={selectedConversation}
            channel={selectedChannel}
            onBack={() => select(null)}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center p-8">
            <EmptyState title="Select a conversation" description="Choose a direct message, group or channel to start chatting." />
          </div>
        )}
      </section>
      {dialog}
    </div>
  );
}

function ListSkeleton() {
  return <div className="space-y-2 p-2">{[1, 2, 3, 4].map((i) => <div key={i} className="skeleton h-12 rounded-lg" />)}</div>;
}

function NewButton({ kind, onDm, onCreatedGroup, onCreatedChannel }: { kind: string; onDm: (uid: string) => void; onCreatedGroup: (id: string) => void; onCreatedChannel: (id: string) => void }) {
  const { hasPermission } = useAuth();
  const departments = useDepartments();
  const [open, setOpen] = useState(false);
  const [dmUser, setDmUser] = useState("");
  const [groupName, setGroupName] = useState("");
  const [groupMembers, setGroupMembers] = useState<string[]>([]);
  const [channelName, setChannelName] = useState("");
  const [channelType, setChannelType] = useState("public");
  const [channelDesc, setChannelDesc] = useState("");
  const [channelDept, setChannelDept] = useState("");
  const [channelMembers, setChannelMembers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const createGroup = async () => {
    setBusy(true);
    try {
      const d = await api.post<{ conversation: ConversationItem }>("/api/conversations", { type: "group", name: groupName, participantIds: groupMembers });
      toast("Group created."); setOpen(false); onCreatedGroup(d.conversation.id);
    } catch (e) { toast(errMessage(e), "error"); } finally { setBusy(false); }
  };
  const createChannel = async () => {
    setBusy(true);
    try {
      const d = await api.post<{ channel: ChannelItem }>("/api/channels", { name: channelName, type: channelType, description: channelDesc, department: channelDept || undefined, memberIds: channelMembers });
      toast("Channel created."); setOpen(false); onCreatedChannel(d.channel.id);
    } catch (e) { toast(errMessage(e), "error"); } finally { setBusy(false); }
  };

  return (
    <>
      <Button size="icon" onClick={() => setOpen(true)} title={kind === "channels" ? "Create channel" : "New message / group"}><Plus className="h-5 w-5" /></Button>
      <Modal open={open} onClose={() => setOpen(false)} title={kind === "channels" ? "Create channel" : "New message"}>
        {kind === "conversations" ? (
          <div className="space-y-4">
            <Field label="Direct message"><UserSelect value={dmUser} onChange={setDmUser} placeholder="Pick a teammate" /></Field>
            <Button className="w-full" disabled={!dmUser} onClick={() => { onDm(dmUser); setOpen(false); }}>Open DM</Button>
            <div className="border-t border-ink-100 pt-4">
              <p className="mb-3 text-sm font-semibold text-ink-900">Or create a group</p>
              <div className="space-y-3">
                <Field label="Group name"><Input value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="e.g. Product launch" /></Field>
                <Field label="Participants"><UserMultiPicker value={groupMembers} onChange={setGroupMembers} /></Field>
                <Button variant="secondary" className="w-full" disabled={!groupName.trim() || groupMembers.length === 0 || busy} loading={busy} onClick={() => void createGroup()}>Create group</Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {!hasPermission("channels.create") && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 border border-amber-200">You need the channels.create permission to create channels. Ask an admin if blocked.</p>}
            <Field label="Channel name"><Input value={channelName} onChange={(e) => setChannelName(e.target.value)} placeholder="e.g. product-updates" /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Type">
                <Select value={channelType} onChange={(e) => setChannelType(e.target.value)}>
                  <option value="public">Public</option><option value="private">Private</option><option value="department">Department</option><option value="project">Project</option><option value="general">General</option>
                  {hasPermission("announcements.manage") && <option value="announcement">Announcements</option>}
                </Select>
              </Field>
              {channelType === "department" && (
                <Field label="Department"><Select value={channelDept} onChange={(e) => setChannelDept(e.target.value)}><option value="">Select…</option>{(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
              )}
            </div>
            <Field label="Description"><Input value={channelDesc} onChange={(e) => setChannelDesc(e.target.value)} placeholder="What is this channel for?" /></Field>
            <Field label="Initial members"><UserMultiPicker value={channelMembers} onChange={setChannelMembers} /></Field>
            <Button className="w-full" disabled={!channelName.trim() || busy} loading={busy} onClick={() => void createChannel()}>Create channel</Button>
          </div>
        )}
      </Modal>
    </>
  );
}

function ChatWindow({ selection, conversation, channel, onBack }: {
  selection: Exclude<Selection, null>;
  conversation?: ConversationItem;
  channel?: ChannelItem;
  onBack: () => void;
}) {
  const { user, hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { confirm, dialog } = useConfirm();
  const [body, setBody] = useState("");
  const [replyTo, setReplyTo] = useState<MessageItem | null>(null);
  const [attachments, setAttachments] = useState<string[]>([]);
  const [attachOpen, setAttachOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const [showPinned, setShowPinned] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [typingUsers, setTypingUsers] = useState<string[]>([]);
  const [onlineIds, setOnlineIds] = useState<Set<string>>(new Set());
  const [older, setOlder] = useState<MessageItem[]>([]);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastReadMsgId = useRef<string>("");

  const basePath = selection.kind === "conversation" ? `/api/conversations/${selection.id}` : `/api/channels/${selection.id}`;
  const messagesQ = useQuery({
    queryKey: ["messages", selection.kind, selection.id, showSearch ? searchText : ""],
    queryFn: () => api.get<{ items: MessageItem[]; hasMore: boolean }>(`${basePath}/messages?limit=50${showSearch && searchText.trim() ? `&search=${encodeURIComponent(searchText.trim())}` : ""}`),
  });
  const pinnedQ = useQuery({
    queryKey: ["messages", selection.kind, selection.id, "pinned"],
    queryFn: () => api.get<{ items: MessageItem[] }>(`${basePath}/messages?pinned=true&limit=30`),
    enabled: showPinned,
  });

  const messages = useMemo(() => {
    const base = messagesQ.data?.items ?? [];
    if (showSearch) return base;
    const merged = [...older, ...base];
    const seen = new Map<string, MessageItem>();
    for (const m of merged) seen.set(m.id, m);
    return [...seen.values()].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }, [messagesQ.data, older, showSearch]);

  // Initial hasMore
  useEffect(() => { setHasMoreOlder(!!messagesQ.data?.hasMore); }, [messagesQ.data?.hasMore]);

  // Auto-scroll to bottom on new messages (when near bottom or first load)
  const stickRef = useRef(true);
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, selection.id]);

  // Join socket room + typing/presence listeners
  useEffect(() => {
    const socket = getSocket();
    const join = () => {
      if (selection.kind === "conversation") socket.emit("conversation:join", selection.id);
      else socket.emit("channel:join", selection.id);
    };
    join();
    socket.on("connect", join);
    const onTypingStart = (d: any) => {
      if (d.userId === user?.id) return;
      setTypingUsers((prev) => [...new Set([...prev, d.userId])]);
    };
    const onTypingStop = (d: any) => setTypingUsers((prev) => prev.filter((u) => u !== d.userId));
    const onOnline = (d: any) => setOnlineIds((prev) => new Set(prev).add(d.userId));
    const onOffline = (d: any) => setOnlineIds((prev) => { const s = new Set(prev); s.delete(d.userId); return s; });
    socket.on("typing:start", onTypingStart);
    socket.on("typing:stop", onTypingStop);
    socket.on("user:online", onOnline);
    socket.on("user:offline", onOffline);
    return () => {
      socket.off("connect", join);
      socket.off("typing:start", onTypingStart);
      socket.off("typing:stop", onTypingStop);
      socket.off("user:online", onOnline);
      socket.off("user:offline", onOffline);
    };
  }, [selection.kind, selection.id, user?.id]);

  // Mark read when latest message changes
  useEffect(() => {
    const last = messages[messages.length - 1];
    if (!last || last.sender?.id === user?.id) return;
    if (lastReadMsgId.current === last.id) return;
    lastReadMsgId.current = last.id;
    api.post(`${basePath}/read`).then(() => {
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
      queryClient.invalidateQueries({ queryKey: ["channels"] });
      getSocket().emit("message:read", selection.kind === "conversation" ? { conversationId: selection.id } : { channelId: selection.id });
    }).catch(() => undefined);
  }, [messages, basePath, selection.kind, selection.id, user?.id, queryClient]);

  const emitTyping = useCallback((started: boolean) => {
    const socket = getSocket();
    const payload = selection.kind === "conversation" ? { conversationId: selection.id } : { channelId: selection.id };
    socket.emit(started ? "typing:start" : "typing:stop", payload);
  }, [selection.kind, selection.id]);

  const onBodyChange = (v: string) => {
    setBody(v);
    emitTyping(true);
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => emitTyping(false), 2000);
  };

  const send = async () => {
    const text = body.trim();
    if ((!text && attachments.length === 0) || sending) return;
    setSending(true);
    emitTyping(false);
    try {
      await api.post(`${basePath}/messages`, {
        body: text, replyToId: replyTo?.id ?? null, attachmentIds: attachments,
        clientId: (crypto as any).randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
      });
      setBody(""); setReplyTo(null); setAttachments([]);
      queryClient.invalidateQueries({ queryKey: ["messages", selection.kind, selection.id] });
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
      queryClient.invalidateQueries({ queryKey: ["channels"] });
      stickRef.current = true;
    } catch (e) {
      toast(errMessage(e), "error");
    } finally { setSending(false); }
  };

  const loadOlder = async () => {
    const oldest = messages[0];
    if (!oldest) return;
    try {
      const data = await api.get<{ items: MessageItem[]; hasMore: boolean }>(`${basePath}/messages?limit=50&before=${encodeURIComponent(oldest.createdAt)}`);
      setOlder((prev) => [...data.items, ...prev]);
      setHasMoreOlder(data.hasMore);
      const el = scrollRef.current;
      if (el) requestAnimationFrame(() => { el.scrollTop = Math.min(el.scrollHeight, 400); });
    } catch (e) { toast(errMessage(e), "error"); }
  };

  const actMut = useMutation({
    mutationFn: async (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["messages", selection.kind, selection.id] });
      queryClient.invalidateQueries({ queryKey: ["messages", selection.kind, selection.id, "pinned"] });
    },
    onError: (e) => toast(errMessage(e), "error"),
  });

  const title = selection.kind === "conversation"
    ? (conversation?.type === "dm" ? conversation.otherUser?.fullName ?? "Direct message" : conversation?.name || "Group")
    : channel ? `# ${channel.name}` : "Channel";
  const isChannelModerator = selection.kind === "channel" && channel && (channel.myRole === "moderator" || channel.createdBy === user?.id || hasPermission("channels.manage"));
  const isGroupAdmin = selection.kind === "conversation" && conversation && conversation.type === "group" && (conversation.admins.includes(user?.id ?? "") || conversation.createdBy === user?.id);
  const canModerate = !!isChannelModerator || hasPermission("messages.moderate");
  // Identity (avatar + name) is shown per-message only where multiple people post: groups & channels. DMs stay clean bubbles.
  const showIdentity = selection.kind === "channel" || (selection.kind === "conversation" && conversation?.type === "group");
  const otherTyping = typingUsers.filter((u) => u !== user?.id);
  const otherOnline = selection.kind === "conversation" && conversation?.type === "dm" && conversation.otherUser ? onlineIds.has(conversation.otherUser.id) : false;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b border-ink-100 px-4 py-3">
        <button className="text-ink-500 hover:text-ink-900 md:hidden" onClick={onBack} aria-label="Back">←</button>
        {selection.kind === "conversation" && conversation?.type === "dm" && conversation.otherUser ? (
          <span className="relative">
            <Avatar name={conversation.otherUser.fullName} avatarUrl={conversation.otherUser.avatarUrl} size="sm" />
            <span className={cn("absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white", otherOnline ? "bg-emerald-500" : "bg-ink-300")} />
          </span>
        ) : selection.kind === "channel" ? (
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-ink-100 text-ink-500"><Hash className="h-4 w-4" /></span>
        ) : (
          <Avatar name={title} size="sm" />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-ink-950">{title}</p>
          <p className="truncate text-xs text-ink-400">
            {otherTyping.length > 0 ? <span className="text-brand-700">typing…</span> :
              selection.kind === "conversation"
                ? conversation?.type === "dm" ? (otherOnline ? "Online" : "Offline") : `${conversation?.members.length ?? 0} members`
                : `${titleCase(channel?.type ?? "")} channel${channel?.description ? ` · ${channel.description}` : ""}`}
          </p>
        </div>
        <button className="rounded-lg p-2 text-ink-500 hover:bg-ink-100" onClick={() => setShowSearch((v) => !v)} title="Search messages"><Search className="h-4.5 w-4.5 h-5 w-5" /></button>
        <button className="rounded-lg p-2 text-ink-500 hover:bg-ink-100" onClick={() => setShowPinned((v) => !v)} title="Pinned messages"><Pin className="h-5 w-5" /></button>
        {(isGroupAdmin || isChannelModerator) && <button className="rounded-lg p-2 text-ink-500 hover:bg-ink-100" onClick={() => setShowSettings(true)} title="Settings"><Settings2 className="h-5 w-5" /></button>}
      </header>

      {showSearch && (
        <div className="border-b border-ink-100 bg-ink-50/60 px-4 py-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <input autoFocus value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Search in this conversation…" className="input pl-9" />
          </div>
          {showSearch && searchText && <p className="mt-1.5 text-xs text-ink-400">{messagesQ.isFetching ? "Searching…" : `${messages.length} result(s)`} — only visible to members.</p>}
        </div>
      )}
      {showPinned && (
        <div className="border-b border-ink-100 bg-amber-50/60 px-4 py-3">
          <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-ink-700"><Pin className="h-3.5 w-3.5" />Pinned messages</p>
          {(pinnedQ.data?.items ?? []).length === 0 ? <p className="text-sm text-ink-500">Nothing pinned yet.</p> : (
            <ul className="space-y-1.5">
              {(pinnedQ.data?.items ?? []).map((m) => (
                <li key={m.id} className="rounded-lg bg-white px-3 py-2 text-sm shadow-sm">
                  <span className="font-medium text-ink-900">{m.sender?.fullName}</span> <span className="text-xs text-ink-400">{fmtTime(m.createdAt)}</span>
                  <p className="truncate text-ink-700">{m.body || "(attachment)"}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {selection.kind === "channel" && channel && !channel.isMember && (
        <div className="flex items-center justify-between gap-3 border-b border-ink-100 bg-brand-50 px-4 py-2.5 text-sm text-ink-700">
          <span>You're viewing this public channel. Join to post messages.</span>
          <Button size="sm" onClick={async () => { try { await api.post(`/api/channels/${channel.id}/join`); queryClient.invalidateQueries({ queryKey: ["channels"] }); toast("Joined channel."); } catch (e) { toast(errMessage(e), "error"); } }}>Join channel</Button>
        </div>
      )}

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4" onScroll={(e) => { const el = e.currentTarget; stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120; }}>
        {messagesQ.isLoading ? (
          <div className="space-y-3">{[1, 2, 3].map((i) => <div key={i} className="skeleton h-14 rounded-xl" />)}</div>
        ) : messages.length === 0 ? (
          <EmptyState title={showSearch ? "No matching messages" : "No messages yet"} description={showSearch ? "Try a different search term." : "Say hello to start the conversation."} />
        ) : (
          <>
            {hasMoreOlder && !showSearch && (
              <div className="mb-3 text-center"><Button variant="secondary" size="sm" onClick={() => void loadOlder()}>Load older messages</Button></div>
            )}
            <div className="space-y-1">
              {messages.map((m, i) => {
                const prev = messages[i - 1];
                const grouped = prev && prev.sender?.id === m.sender?.id && new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60_000 && !m.deleted;
                const readByOther = !showIdentity && m.sender?.id === user?.id && (() => {
                  const others = (conversation?.members ?? []).filter((mem) => mem.user.id !== user?.id);
                  return others.length > 0 && others.every((mem) => !!mem.lastReadAt && new Date(mem.lastReadAt).getTime() >= new Date(m.createdAt).getTime());
                })();
                const otherUserId = (conversation?.members ?? []).find((mem) => mem.user.id !== user?.id)?.user.id;
                const deliveredToOther = !showIdentity && m.sender?.id === user?.id && (!!readByOther || (!!otherUserId && (m.deliveredTo ?? []).includes(otherUserId)));
                return (
                  <MessageRow key={m.id} message={m} grouped={!!grouped} showIdentity={showIdentity} readByOther={readByOther} deliveredToOther={deliveredToOther} replyPreview={m.replyTo ? messages.find((x) => x.id === m.replyTo) : undefined}
                    canModerate={canModerate} confirm={confirm}
                    onReply={() => setReplyTo(m)}
                    onReact={(emoji) => actMut.mutate(() => api.post(`/api/messages/${m.id}/reactions`, { emoji }))}
                    onPin={() => actMut.mutate(() => api.post(`/api/messages/${m.id}/pin`))}
                    onDelete={async () => { if (await confirm("Delete message?", "This message will be removed for everyone. This cannot be undone.", "Delete")) actMut.mutate(() => api.del(`/api/messages/${m.id}`)); }}
                    onEdit={async (text) => { await api.patch(`/api/messages/${m.id}`, { body: text }); queryClient.invalidateQueries({ queryKey: ["messages", selection.kind, selection.id] }); }}
                  />
                );
              })}
            </div>
          </>
        )}
      </div>

      {otherTyping.length > 0 && (
        <div className="px-4 pb-1 text-xs text-ink-400"><span className="inline-flex items-center gap-1"><span className="flex gap-0.5">{[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink-400" style={{ animationDelay: `${i * 120}ms` }} />)}</span>typing…</span></div>
      )}

      <div className="border-t border-ink-100 px-3 py-3 sm:px-4">
        {replyTo && (
          <div className="mb-2 flex items-center gap-2 rounded-lg bg-ink-50 px-3 py-2 text-[13px] text-ink-600">
            <Reply className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Replying to <b>{replyTo.sender?.fullName}</b>: {replyTo.body || "(attachment)"}</span>
            <button onClick={() => setReplyTo(null)} aria-label="Cancel reply"><X className="h-4 w-4" /></button>
          </div>
        )}
        {attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {attachments.map((fid) => <AttachmentChip key={fid} fileId={fid} onRemove={() => setAttachments((prev) => prev.filter((x) => x !== fid))} />)}
          </div>
        )}
        <div className="flex items-end gap-1.5">
          <button type="button" className="rounded-lg p-2 text-ink-500 hover:bg-ink-100" title="Attach document (upload or pick from system files)" onClick={() => setAttachOpen(true)}><Paperclip className="h-5 w-5" /></button>
          <Textarea
            value={body}
            onChange={(e) => onBodyChange(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
            rows={1}
            placeholder={selection.kind === "channel" && channel && !channel.isMember ? "Join the channel to post…" : "Write a message… (Enter to send)"}
            className="max-h-32 min-h-[40px] flex-1"
            disabled={selection.kind === "channel" && channel && !channel.isMember && channel.type === "private"}
          />
          <Button onClick={() => void send()} loading={sending} disabled={!body.trim() && attachments.length === 0} size="icon" title="Send"><SendHorizonal className="h-4 w-4" /></Button>
        </div>
        <p className="mt-1.5 hidden text-[11px] text-ink-400 sm:block">Enter to send · Shift+Enter for a new line · Messages are stored securely on company servers.</p>
      </div>

      <FileAttachPicker open={attachOpen} selected={attachments} onToggle={(fid) => setAttachments((prev) => prev.includes(fid) ? prev.filter((x) => x !== fid) : [...prev, fid])} onClose={() => setAttachOpen(false)}
        conversationId={selection.kind === "conversation" ? selection.id : undefined}
        channelId={selection.kind === "channel" ? selection.id : undefined} />
      {showSettings && selection.kind === "conversation" && conversation && (
        <GroupSettingsModal conversation={conversation} onClose={() => setShowSettings(false)} navigate={navigate} />
      )}
      {showSettings && selection.kind === "channel" && channel && (
        <ChannelSettingsModal channel={channel} onClose={() => setShowSettings(false)} navigate={navigate} />
      )}
      {dialog}
    </div>
  );
}

function AttachmentChip({ fileId, onRemove }: { fileId: string; onRemove?: () => void }) {
  const q = useQuery({ queryKey: ["file", fileId], queryFn: () => api.get<{ file: FileItem }>(`/api/files/${fileId}`), staleTime: 60_000 });
  const f = q.data?.file;
  const open = async () => {
    try { const url = await downloadFileObjectUrl(fileId); triggerDownload(url, f?.name ?? "file"); }
    catch (e) { toast(errMessage(e), "error"); }
  };
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-ink-100 py-1 pl-2.5 pr-1.5 text-xs font-medium text-ink-700">
      <button onClick={() => void open()} className="max-w-[180px] truncate hover:underline" title={f ? `${f.name} · ${fileSize(f.size)}` : fileId}>{f?.name ?? "Loading file…"}</button>
      {onRemove && <button onClick={onRemove} aria-label="Remove attachment"><X className="h-3.5 w-3.5" /></button>}
    </span>
  );
}

/** First-page PDF thumbnail rendered client-side with PDF.js (lazy chunk, only for PDFs in view). */
function PdfPreviewStrip({ fileId, file, onOpen }: { fileId: string; file: FileItem; onOpen: () => void }) {
  const [thumb, setThumb] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const pdfjs: any = await import("pdfjs-dist");
        const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        const blobUrl = await downloadFileObjectUrl(fileId, true);
        const buf = await (await fetch(blobUrl)).arrayBuffer();
        URL.revokeObjectURL(blobUrl);
        const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
        const page = await doc.getPage(1);
        const viewport = page.getViewport({ scale: 1.4 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas unavailable");
        await (page as any).render({ canvasContext: ctx, viewport }).promise;
        if (alive) setThumb(canvas.toDataURL("image/png"));
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => { alive = false; };
  }, [fileId]);

  if (failed) {
    return (
      <button onClick={onOpen} className="flex h-32 w-full flex-col items-center justify-center gap-1.5 bg-ink-50 text-ink-400" title="Open PDF">
        <FileText className="h-9 w-9" />
        <span className="text-[11px]">PDF preview unavailable — click to open</span>
      </button>
    );
  }
  return (
    <button onClick={onOpen} className="relative block h-32 w-full overflow-hidden bg-white" title="Preview PDF">
      {thumb
        ? <img src={thumb} alt={file.name} className="h-full w-full object-cover object-top" />
        : <span className="skeleton flex h-full items-center justify-center"><FileText className="h-8 w-8 text-ink-300" /></span>}
      <span className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-black/10 to-transparent" />
    </button>
  );
}

/** Rich chat attachment: inline image, PDF card with first-page preview strip, or document card — click to open. */
function MessageAttachment({ fileId }: { fileId: string }) {
  const q = useQuery({ queryKey: ["file", fileId], queryFn: () => api.get<{ file: FileItem }>(`/api/files/${fileId}`), staleTime: 60_000 });
  const f = q.data?.file;
  const isImage = !!f?.mimeType.startsWith("image/");
  const isPdf = !!f && (f.mimeType.includes("pdf") || f.name.toLowerCase().endsWith(".pdf"));
  const isText = !!f && (f.mimeType.startsWith("text/") || f.mimeType.includes("json") || f.mimeType.includes("xml"));
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  useEffect(() => {
    if (!isImage) return; // PDFs render their own thumbnail via PdfPreviewStrip
    let alive = true;
    let created: string | null = null;
    downloadFileObjectUrl(fileId, true).then((u) => { created = u; if (alive) setPreviewUrl(u); }).catch(() => undefined);
    return () => { alive = false; if (created) URL.revokeObjectURL(created); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId, isImage, isPdf]);

  const download = async () => {
    try { const url = await downloadFileObjectUrl(fileId); triggerDownload(url, f?.name ?? "file"); }
    catch (e) { toast(errMessage(e), "error"); }
  };
  const open = () => {
    if (isImage || isPdf || isText) setViewerOpen(true);
    else void download();
  };

  if (q.isLoading) return <div className="skeleton h-24 w-full max-w-[280px] rounded-[20px]" />;
  if (!f) {
    return (
      <button onClick={() => void download()} className="inline-flex items-center gap-1.5 rounded-full bg-ink-100 py-1 pl-2.5 pr-2.5 text-xs font-medium text-ink-700">
        <FileText className="h-3.5 w-3.5" /> Attachment
      </button>
    );
  }

  if (isImage) {
    return (
      <>
        <button onClick={() => setViewerOpen(true)} className="block w-full max-w-[280px] overflow-hidden rounded-[20px] border border-ink-100 bg-ink-100 text-left" title="Open image">
          {previewUrl
            ? <img src={previewUrl} alt={f.name} className="max-h-72 w-full object-cover" onError={() => setPreviewUrl(null)} />
            : <span className="flex h-40 items-center justify-center text-ink-400"><FileImage className="h-8 w-8" /></span>}
        </button>
        {viewerOpen && previewUrl && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center bg-ink-950/90 p-4" onClick={() => setViewerOpen(false)} role="dialog" aria-label={f.name}>
            <img src={previewUrl} alt={f.name} className="max-h-[92vh] max-w-full rounded-xl object-contain" />
            <button className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20" onClick={() => setViewerOpen(false)} aria-label="Close"><X className="h-5 w-5" /></button>
            <span className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-xs text-white">{f.name}</span>
          </div>
        )}
      </>
    );
  }

  const ext = (f.name.split(".").pop() ?? "").toUpperCase();
  const meta = isPdf
    ? `${f.pdfPages ? `${f.pdfPages} page${f.pdfPages === 1 ? "" : "s"} • ` : ""}${fileSize(f.size)} • pdf`
    : `${fileSize(f.size)}${ext ? ` • ${ext}` : ""}`;
  const DocIcon = f.mimeType.includes("spreadsheet") || /\.(xlsx|csv)$/i.test(f.name) ? FileSpreadsheet
    : /\.(zip|rar|7z|tar|gz)$/i.test(f.name) ? FileArchive
    : FileText;
  const iconColor = f.mimeType.includes("spreadsheet") || /\.(xlsx|csv)$/i.test(f.name) ? "text-emerald-600 bg-emerald-50"
    : /\.(zip|rar|7z|tar|gz)$/i.test(f.name) ? "text-amber-600 bg-amber-50"
    : f.mimeType.includes("presentation") || /\.(pptx?|odp)$/i.test(f.name) ? "text-orange-600 bg-orange-50"
    : "text-sky-600 bg-sky-50";
  return (
    <div className="w-full max-w-[280px] overflow-hidden rounded-[20px] border border-ink-100 bg-white text-ink-900 shadow-sm">
      {isPdf && <PdfPreviewStrip fileId={fileId} file={f} onOpen={() => setViewerOpen(true)} />}
      <div className="flex w-full items-center gap-2.5 px-3 py-2.5">
        <button onClick={open} className="flex min-w-0 flex-1 items-center gap-2.5 text-left" title={f.name}>
          {isPdf ? (
            <span className="flex h-9 w-8 shrink-0 items-center justify-center rounded-md bg-red-500 text-[9px] font-extrabold tracking-wide text-white">PDF</span>
          ) : (
            <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", iconColor)}><DocIcon className="h-5 w-5" /></span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-ink-900">{f.name}</span>
            <span className="block truncate text-[11px] text-ink-400">{meta}</span>
          </span>
        </button>
        <button onClick={() => void download()} className="shrink-0 rounded-lg p-1.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700" title="Download" aria-label={`Download ${f.name}`}>
          <Download className="h-4 w-4" />
        </button>
      </div>
      {viewerOpen && (isPdf || isText) && <AttachmentViewer fileId={fileId} file={f} onClose={() => setViewerOpen(false)} />}
    </div>
  );
}

function AttachmentViewer({ fileId, file, onClose }: { fileId: string; file: FileItem; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    let created: string | null = null;
    downloadFileObjectUrl(fileId, true).then((u) => { created = u; if (alive) setUrl(u); }).catch((e) => { if (alive) setError(errMessage(e)); });
    return () => { alive = false; if (created) URL.revokeObjectURL(created); };
  }, [fileId]);
  const download = async () => {
    try { const u = await downloadFileObjectUrl(fileId); triggerDownload(u, file.name); }
    catch (e) { toast(errMessage(e), "error"); }
  };
  return (
    <Modal open onClose={onClose} title={file.name} wide>
      {error && <p className="py-6 text-center text-sm text-red-600">{error}</p>}
      {!url && !error && <div className="flex justify-center py-10"><Spinner /></div>}
      {url && <iframe src={url} title={file.name} className="h-[65vh] w-full rounded-xl border border-ink-200 bg-white" />}
      <div className="mt-3 text-right">
        <Button variant="secondary" size="sm" onClick={() => void download()}><Download className="h-4 w-4" />Download</Button>
      </div>
    </Modal>
  );
}

function MessageRow({ message: m, grouped, showIdentity, readByOther, deliveredToOther, replyPreview, canModerate, onReply, onReact, onPin, onDelete, onEdit, confirm }: {
  message: MessageItem;
  grouped: boolean;
  showIdentity: boolean;
  readByOther?: boolean;
  deliveredToOther?: boolean;
  replyPreview?: MessageItem;
  canModerate: boolean;
  onReply: () => void; onReact: (e: string) => void; onPin: () => void; onDelete: () => void; onEdit: (t: string) => Promise<void>;
  confirm: (t: string, msg: string, label?: string) => Promise<boolean>;
}) {
  const { user } = useAuth();
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const own = m.sender?.id === user?.id;
  const groupedReactions = useMemo(() => {
    const map = new Map<string, { count: number; mine: boolean }>();
    for (const r of m.reactions) {
      const cur = map.get(r.emoji) ?? { count: 0, mine: false };
      cur.count++;
      if (r.user === user?.id) cur.mine = true;
      map.set(r.emoji, cur);
    }
    return [...map.entries()];
  }, [m.reactions, user?.id]);

  if (m.deleted) {
    return (
      <div className={cn("px-2 py-1 text-[13px] italic text-ink-300", own && "text-right")}>
        This message was deleted.
      </div>
    );
  }

  const editForm = (
    <form className={cn("mt-1", own && "w-64 max-w-[70vw]")} onSubmit={async (e) => { e.preventDefault(); try { await onEdit(editing!); setEditing(null); } catch (err) { toast(errMessage(err), "error"); } }}>
      <Textarea rows={2} value={editing ?? ""} onChange={(e) => setEditing(e.target.value)} autoFocus />
      <div className={cn("mt-1.5 flex gap-2", own && "justify-end")}>
        <Button type="submit" size="sm" variant={own ? "secondary" : "primary"}>Save</Button>
        <Button type="button" variant="secondary" size="sm" onClick={() => setEditing(null)}>Cancel</Button>
      </div>
    </form>
  );
  const attachmentsRow = m.attachments.length > 0 && (
    <div className={cn("mt-1.5 flex flex-wrap gap-1.5", own && "justify-end")}>
      {m.attachments.map((fid) => <MessageAttachment key={fid} fileId={fid} />)}
    </div>
  );
  const reactionsRow = groupedReactions.length > 0 && (
    <div className={cn("mt-1.5 flex flex-wrap gap-1", own && "justify-end")}>
      {groupedReactions.map(([emoji, info]) => (
        <button key={emoji} onClick={() => onReact(emoji)} className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs", info.mine ? "border-brand-500 bg-brand-50" : "border-ink-200 bg-white hover:bg-ink-50")}>
          {emoji} <span className="font-medium text-ink-600">{info.count}</span>
        </button>
      ))}
    </div>
  );

  return (
    <div className={cn("group relative rounded-lg px-2 py-1 hover:bg-ink-50", grouped ? "mt-0" : "mt-3")}>
      {replyPreview && (own ? (
        <div className={cn("mb-1 ml-auto max-w-[78%] border-r-2 border-brand-300 pr-2 text-right text-xs text-ink-400 sm:max-w-[65%]", showIdentity ? "mr-11" : "mr-2")}>
          <span className="font-medium">{replyPreview.sender?.fullName}:</span> {(replyPreview.body || "(attachment)").slice(0, 90)}
        </div>
      ) : (
        <div className={cn("mb-1 border-l-2 border-ink-200 pl-2 text-xs text-ink-400", showIdentity ? "ml-11" : "ml-2")}>
          <span className="font-medium">{replyPreview.sender?.fullName}:</span> {(replyPreview.body || "(attachment)").slice(0, 90)}
        </div>
      ))}
      {own ? (
        <div className="flex flex-row-reverse gap-2.5">
          {showIdentity && (!grouped ? (
            <Avatar name={m.sender?.fullName ?? "?"} avatarUrl={m.sender?.avatarUrl} size="sm" className="mt-0.5" />
          ) : (
            <span className="flex w-8 shrink-0 pl-1 pt-1 text-[10px] text-transparent group-hover:text-ink-400">{fmtTime(m.createdAt)}</span>
          ))}
          <div className="min-w-0 max-w-[78%] sm:max-w-[65%]">
            <div className="rounded-[20px] rounded-br-md bg-brand-600 px-3.5 py-2 text-white shadow-sm">
              {showIdentity && !grouped && (
                <p className="mb-0.5 text-right text-[11px] text-white/70">
                  {fmtTime(m.createdAt)}{m.editedAt ? " · edited" : ""}
                  {m.pinned && <Pin className="ml-1.5 inline h-3 w-3 text-amber-300" />}
                </p>
              )}
              {editing !== null ? editForm : !showIdentity ? (
                <>
                  {attachmentsRow}
                  <div className="flex items-end gap-2">
                    <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-white">{m.body}</p>
                    <span className="flex shrink-0 items-center gap-0.5 pb-0.5 text-[10px] text-white/60">
                      {fmtTime(m.createdAt)}{m.editedAt ? " · edited" : ""}
                      {m.pinned && <Pin className="h-3 w-3 text-amber-300" />}
                      {readByOther
                        ? <CheckCheck className="h-4 w-4 text-sky-300" aria-label="Seen" />
                        : deliveredToOther
                          ? <CheckCheck className="h-4 w-4 text-white/60" aria-label="Delivered" />
                          : <Check className="h-4 w-4 text-white/40" aria-label="Sent" />}
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-white">{m.body}</p>
                  {attachmentsRow}
                </>
              )}
            </div>
            {reactionsRow}
          </div>
        </div>
      ) : !showIdentity ? (
        <div className="min-w-0 max-w-[78%] sm:max-w-[65%]">
          <div className="rounded-[20px] rounded-bl-md bg-ink-100 px-3.5 py-2">
            {editing !== null ? editForm : (
              <>
                {attachmentsRow}
                <div className="flex items-end gap-2">
                  <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-800">{m.body}</p>
                  <span className="flex shrink-0 items-center gap-0.5 pb-0.5 text-[10px] text-ink-400">
                    {fmtTime(m.createdAt)}{m.editedAt ? " · edited" : ""}
                    {m.pinned && <Pin className="h-3 w-3 text-amber-600" />}
                  </span>
                </div>
              </>
            )}
          </div>
          {reactionsRow}
        </div>
      ) : (
      <div className="flex gap-2.5">
        {!grouped ? (
          <Avatar name={m.sender?.fullName ?? "?"} avatarUrl={m.sender?.avatarUrl} size="sm" className="mt-0.5" />
        ) : (
          <span className="flex w-8 shrink-0 justify-end pr-1 pt-1 text-[10px] text-transparent group-hover:text-ink-400">{fmtTime(m.createdAt)}</span>
        )}
        <div className="min-w-0 flex-1">
          {!grouped && (
            <p className="text-[13px]">
              <span className="font-semibold text-ink-900">{summaryLabel(m.sender)}</span>{" "}
              <span className="text-xs font-normal text-ink-400">{fmtTime(m.createdAt)}{m.editedAt ? " · edited" : ""}</span>
              {m.pinned && <Pin className="ml-1.5 inline h-3 w-3 text-amber-600" />}
            </p>
          )}
          {editing !== null ? editForm : (
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-800">{m.body}</p>
          )}
          {attachmentsRow}
          {reactionsRow}
        </div>
      </div>
      )}

      {/* Hover actions */}
      <div className={cn("absolute -top-3 hidden items-center gap-0.5 rounded-lg border border-ink-200 bg-white px-1 py-0.5 shadow-md group-hover:flex", own ? "left-3" : "right-3")}>
        <div className="relative">
          <button className="rounded-md p-1.5 text-ink-500 hover:bg-ink-100" title="React" onClick={() => setEmojiOpen((v) => !v)}><Smile className="h-4 w-4" /></button>
          {emojiOpen && (
            <div className="absolute bottom-full right-0 z-20 mb-1 flex gap-0.5 rounded-xl border border-ink-200 bg-white p-1.5 shadow-xl">
              {EMOJIS.map((e) => <button key={e} className="rounded-lg px-1.5 py-1 text-base hover:bg-ink-100" onClick={() => { onReact(e); setEmojiOpen(false); }}>{e}</button>)}
            </div>
          )}
        </div>
        <button className="rounded-md p-1.5 text-ink-500 hover:bg-ink-100" title="Reply" onClick={onReply}><Reply className="h-4 w-4" /></button>
        <button className="rounded-md p-1.5 text-ink-500 hover:bg-ink-100" title={m.pinned ? "Unpin" : "Pin"} onClick={onPin}><Pin className="h-4 w-4" /></button>
        {own && <button className="rounded-md p-1.5 text-ink-500 hover:bg-ink-100" title="Edit" onClick={() => setEditing(m.body)}><Pencil className="h-4 w-4" /></button>}
        {(own || canModerate) && <button className="rounded-md p-1.5 text-red-500 hover:bg-red-50" title="Delete" onClick={onDelete}><Trash2 className="h-4 w-4" /></button>}
      </div>
    </div>
  );
}

function GroupSettingsModal({ conversation, onClose, navigate }: { conversation: ConversationItem; onClose: () => void; navigate: (p: string) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(conversation.name);
  const [desc, setDesc] = useState(conversation.description);
  const [addIds, setAddIds] = useState<string[]>([]);
  const save = async () => {
    try {
      await api.patch(`/api/conversations/${conversation.id}`, { name: name || undefined, description: desc });
      if (addIds.length) await api.post(`/api/conversations/${conversation.id}/members`, { userIds: addIds });
      toast("Group updated."); queryClient.invalidateQueries({ queryKey: ["conversations"] }); onClose();
    } catch (e) { toast(errMessage(e), "error"); }
  };
  const remove = async (uid: string) => {
    try { await api.del(`/api/conversations/${conversation.id}/members/${uid}`); queryClient.invalidateQueries({ queryKey: ["conversations"] }); }
    catch (e) { toast(errMessage(e), "error"); }
  };
  return (
    <Modal open onClose={onClose} title="Group settings">
      <div className="space-y-4">
        <Field label="Group name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Description"><Input value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <Field label="Add members"><UserMultiPicker value={addIds} onChange={setAddIds} /></Field>
        <div>
          <p className="label">Members ({conversation.members.length})</p>
          <ul className="max-h-48 space-y-1 overflow-y-auto">
            {conversation.members.map((mem) => (
              <li key={mem.user.id} className="flex items-center gap-2 text-sm">
                <Avatar name={mem.user.fullName} avatarUrl={mem.user.avatarUrl} size="xs" />
                <span className="flex-1 truncate">{mem.user.fullName} {conversation.admins.includes(mem.user.id) && <Badge tone="blue">admin</Badge>}</span>
                <button className="text-xs font-medium text-red-600 hover:underline" onClick={() => void remove(mem.user.id)}>Remove</button>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => { onClose(); navigate("/messages"); }}>Leave view</Button><Button onClick={() => void save()}>Save changes</Button></div>
      </div>
    </Modal>
  );
}

function ChannelSettingsModal({ channel, onClose, navigate }: { channel: ChannelItem; onClose: () => void; navigate: (p: string) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(channel.name);
  const [desc, setDesc] = useState(channel.description);
  const [addIds, setAddIds] = useState<string[]>([]);
  const [members, setMembers] = useState<{ user: { id: string; fullName: string; avatarUrl?: string }; role: string }[] | null>(null);
  useEffect(() => {
    api.get<{ members: { user: any; role: string }[] }>(`/api/channels/${channel.id}`).then((d) => setMembers(d.members)).catch(() => undefined);
  }, [channel.id]);
  const save = async () => {
    try {
      await api.patch(`/api/channels/${channel.id}`, { name: name || undefined, description: desc });
      if (addIds.length) await api.post(`/api/channels/${channel.id}/members`, { userIds: addIds });
      toast("Channel updated."); queryClient.invalidateQueries({ queryKey: ["channels"] }); onClose();
    } catch (e) { toast(errMessage(e), "error"); }
  };
  const remove = async (uid: string) => {
    try { await api.del(`/api/channels/${channel.id}/members/${uid}`); setMembers((prev) => (prev ?? []).filter((m) => m.user.id !== uid)); } catch (e) { toast(errMessage(e), "error"); }
  };
  const leave = async () => {
    try { await api.del(`/api/channels/${channel.id}/members/${(members ?? []).find(() => false)?.user.id ?? ""}`); } catch { /* handled below */ }
  };
  void leave;
  return (
    <Modal open onClose={onClose} title={`#${channel.name} settings`} wide>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Description"><Input value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        </div>
        <Field label="Add members"><UserMultiPicker value={addIds} onChange={setAddIds} /></Field>
        <div>
          <p className="label">Members ({members?.length ?? channel.memberCount})</p>
          {!members ? <div className="flex justify-center py-4"><Spinner /></div> : (
            <ul className="max-h-52 space-y-1 overflow-y-auto">
              {members.map((mem) => (
                <li key={mem.user.id} className="flex items-center gap-2 text-sm">
                  <Avatar name={mem.user.fullName} avatarUrl={mem.user.avatarUrl} size="xs" />
                  <span className="flex-1 truncate">{mem.user.fullName}</span>
                  <Badge tone={mem.role === "moderator" ? "blue" : "gray"}>{mem.role}</Badge>
                  <button className="text-xs font-medium text-red-600 hover:underline" onClick={() => void remove(mem.user.id)}>Remove</button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex justify-between gap-2">
          <Button variant="secondary" onClick={() => { onClose(); navigate("/messages?tab=channels"); }}>Close</Button>
          <Button onClick={() => void save()}>Save changes</Button>
        </div>
      </div>
    </Modal>
  );
}
