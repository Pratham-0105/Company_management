export interface UserSummary { id: string; fullName: string; email?: string; avatarUrl?: string }
export interface RoleInfo { id: string; name: string; code: string; privilegeLevel: number; permissions: string[] }
export interface Department { id: string; name: string; code: string; description?: string; head?: UserSummary | null; employeeCount?: number }
export interface CurrentUser {
  id: string; email: string; fullName: string; name: string; status: string; avatarUrl: string;
  role: RoleInfo | null; permissions: string[];
  profile: {
    id: string; employeeCode: string; phone: string;
    department: ({ id: string; name: string } | string | null);
    team: ({ id: string; name: string } | string | null);
    designation: string; manager: ({ id: string; fullName?: string; email?: string } | string | null);
    joiningDate: string | null; skills: string[]; bio: string; timezone: string;
  } | null;
  notificationPrefs: Record<string, boolean>;
  emailVerifiedAt?: string | null;
  createdAt?: string; lastLoginAt?: string | null;
}
export interface EmployeeItem extends CurrentUser { directoryOnly?: boolean }
export interface RoleItem { id: string; name: string; code: string; description: string; permissions: string[]; privilegeLevel: number; isSystem: boolean; userCount: number }
export interface PermissionItem { code: string; label: string; group: string }
export interface ProjectMemberItem { id: string; user: UserSummary; role: string; joinedAt?: string }
export interface Milestone { id: string; title: string; description?: string; dueDate: string | null; status: string; completedAt?: string | null }
export interface ProjectItem {
  id: string; name: string; code: string; description: string;
  owner: UserSummary | null; manager: UserSummary | null;
  department: string | { id: string; name: string } | null;
  status: string; priority: string; visibility: string;
  startDate: string | null; targetDate: string | null; tags: string[];
  progress: number; memberCount: number; createdAt?: string;
}
export interface ChecklistItem { id: string; title: string; done: boolean; assignee: UserSummary | null }
export interface Subtask { id: string; title: string; status: string; assignee: UserSummary | null; dueDate: string | null }
export interface TaskItem {
  id: string; code: string; title: string; description: string;
  project: { id: string; name: string; code: string } | null;
  department: string | null;
  assignees: UserSummary[]; createdBy: UserSummary | null;
  priority: string; status: string; startDate: string | null; dueDate: string | null;
  estimatedHours: number; tags: string[];
  checklist: ChecklistItem[]; subtasks: Subtask[];
  dependencies: string[]; attachments: string[]; recurrence: string;
  overdue: boolean; completedAt: string | null; createdAt?: string; updatedAt?: string;
}
export interface TaskComment { id: string; author: UserSummary; body: string; mentions: string[]; createdAt: string }
export interface TaskActivityItem { id: string; actor: UserSummary | null; action: string; details: Record<string, unknown>; createdAt: string }
export interface FileItem {
  id: string; name: string; originalName: string; mimeType: string; size: number;
  folder: { id: string; name: string } | { id: string } | null;
  uploadedBy: UserSummary | null;
  department: string | { id: string; name: string } | null;
  project: string | { id: string; name: string } | null;
  visibility: string; version: number; pdfPages?: number; deletedAt?: string | null; purgedAt?: string | null; createdAt: string; updatedAt?: string;
  storageProvider?: string;
}
export interface FolderItem {
  id: string; name: string; parent: string | null;
  department: string | null; project: string | null; visibility: string; isSystem: boolean;
  createdBy: UserSummary | null; createdAt?: string;
}
export interface FileVersion { id: string; version: number; size: number; mimeType: string; uploadedBy: UserSummary; createdAt: string; note?: string }
export interface ShareItem { id: string; targetType: string; target: string; granteeType: string; grantee: string | null; access: string; expiresAt: string | null; grantedBy: string; createdAt: string }
export interface MessageItem {
  id: string; conversation: string | null; channel: string | null;
  sender: UserSummary | null; body: string; attachments: string[];
  replyTo: string | null; mentions: string[]; deliveredTo?: string[]; reactions: { user: string; emoji: string }[];
  pinned: boolean; editedAt: string | null; deleted?: boolean; createdAt: string;
}
export interface ConversationItem {
  id: string; type: "dm" | "group"; name: string; description: string; avatarUrl: string;
  members: { user: UserSummary; joinedAt?: string; lastReadAt?: string | null }[];
  otherUser: UserSummary | null; admins: string[]; createdBy: string;
  unreadCount: number;
  lastMessage: { body: string; sender?: UserSummary; createdAt: string } | null;
  lastMessageAt: string | null; createdAt?: string;
}
export interface ChannelItem {
  id: string; name: string; slug?: string; description: string; type: string;
  department: string | null; project: string | null; moderators: string[];
  memberCount: number; isMember: boolean; myRole: string | null; unreadCount: number;
  createdBy?: string; createdAt?: string;
}
export interface NotificationItem {
  id: string; type: string; title: string; body: string; actor?: string | null;
  entityType: string; entityId: string; readAt: string | null; createdAt: string;
}
export interface KnowledgeItem {
  id: string; title: string; content: string; kind: string;
  department: string | null; project: string | null; tags: string[]; visibility: string;
  createdBy: UserSummary | null; lastEditedBy: UserSummary | null; version: number;
  versionHistory?: { version: number; editedAt: string; editedBy: string | null }[];
  createdAt: string; updatedAt: string;
}
export interface AnnouncementItem {
  id: string; title: string; body: string; author: UserSummary | null;
  audience: string; department: string | null; pinned: boolean; expiresAt: string | null; createdAt: string;
}
export interface MeetingParticipant { user: UserSummary; responseStatus: string; respondedAt: string | null }
export interface MeetingItem {
  id: string; title: string; description: string;
  organizer: UserSummary | null;
  participants: MeetingParticipant[];
  startAt: string; endAt: string; timezone: string;
  meetingType: string; meetingLink: string; linkIsPlaceholder: boolean;
  location: string; project: string | null; status: string;
  createdAt?: string; updatedAt?: string;
}
export interface MilestoneOverviewItem { id: string; title: string; dueDate: string | null; status: string; projectId: string; projectName: string; projectCode: string }
export interface CalendarOverview { meetings: MeetingItem[]; tasks: TaskItem[]; milestones: MilestoneOverviewItem[]; from: string; to: string }
export interface Paged<T> { items: T[]; pagination: { page: number; limit: number; total: number; pages: number }; unreadCount?: number }
export const refId = (v: string | { id: string; name: string } | null | undefined): string | null => {
  if (!v) return null;
  return typeof v === "string" ? v : v.id;
};
export const refName = (v: string | { id: string; name: string } | null | undefined, fallback = ""): string => {
  if (!v) return fallback;
  return typeof v === "string" ? fallback || v : v.name;
};
