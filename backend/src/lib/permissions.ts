/** Permission catalog — single source of truth for RBAC codes. */
export const PERMISSIONS = [
  { code: "users.view", label: "View employees", group: "Users" },
  { code: "users.create", label: "Create employees", group: "Users" },
  { code: "users.update", label: "Edit employees", group: "Users" },
  { code: "users.deactivate", label: "Suspend / deactivate employees", group: "Users" },
  { code: "users.invite", label: "Invite employees", group: "Users" },
  { code: "roles.view", label: "View roles", group: "Roles" },
  { code: "roles.manage", label: "Create / edit roles & permissions", group: "Roles" },
  { code: "departments.view", label: "View departments", group: "Organization" },
  { code: "departments.manage", label: "Manage departments", group: "Organization" },
  { code: "teams.manage", label: "Manage teams", group: "Organization" },
  { code: "designations.manage", label: "Manage designations", group: "Organization" },
  { code: "projects.view", label: "View projects", group: "Projects" },
  { code: "projects.create", label: "Create projects", group: "Projects" },
  { code: "projects.update", label: "Edit projects", group: "Projects" },
  { code: "projects.delete", label: "Archive / delete projects", group: "Projects" },
  { code: "projects.manage_members", label: "Manage project members", group: "Projects" },
  { code: "tasks.view", label: "View tasks", group: "Tasks" },
  { code: "tasks.create", label: "Create tasks", group: "Tasks" },
  { code: "tasks.assign", label: "Assign tasks to others", group: "Tasks" },
  { code: "tasks.update", label: "Edit tasks", group: "Tasks" },
  { code: "tasks.delete", label: "Delete tasks", group: "Tasks" },
  { code: "tasks.comment", label: "Comment on tasks", group: "Tasks" },
  { code: "files.view", label: "View files", group: "Files" },
  { code: "files.upload", label: "Upload files", group: "Files" },
  { code: "files.download", label: "Download files", group: "Files" },
  { code: "files.delete", label: "Delete / purge files", group: "Files" },
  { code: "files.share", label: "Share files", group: "Files" },
  { code: "channels.view", label: "View channels", group: "Communication" },
  { code: "channels.create", label: "Create channels & groups", group: "Communication" },
  { code: "channels.manage", label: "Manage channels", group: "Communication" },
  { code: "messages.send", label: "Send messages", group: "Communication" },
  { code: "messages.moderate", label: "Moderate others' messages", group: "Communication" },
  { code: "knowledge.view", label: "View knowledge base", group: "Knowledge" },
  { code: "knowledge.create", label: "Create documents", group: "Knowledge" },
  { code: "knowledge.update", label: "Edit documents", group: "Knowledge" },
  { code: "knowledge.delete", label: "Delete documents", group: "Knowledge" },
  { code: "announcements.manage", label: "Manage announcements", group: "Knowledge" },
  { code: "meetings.view", label: "View meetings", group: "Calendar" },
  { code: "meetings.create", label: "Schedule meetings", group: "Calendar" },
  { code: "meetings.update", label: "Reschedule / respond to meetings", group: "Calendar" },
  { code: "meetings.delete", label: "Cancel meetings", group: "Calendar" },
  { code: "reports.view", label: "View reports & analytics", group: "Reports" },
  { code: "audit.view", label: "View audit logs", group: "Security" },
  { code: "settings.manage", label: "Manage company settings", group: "Security" },
  { code: "storage.view", label: "View storage dashboard", group: "Storage" },
  { code: "storage.manage", label: "Manage storage & quotas", group: "Storage" },
] as const;

export type PermissionCode = (typeof PERMISSIONS)[number]["code"];
export const ALL_PERMISSION_CODES: string[] = PERMISSIONS.map((p) => p.code);

export interface RoleSeed {
  code: string; name: string; description: string; privilegeLevel: number; permissions: string[]; isSystem?: boolean;
}
const pick = (...codes: string[]) => codes;

export const SYSTEM_ROLES: RoleSeed[] = [
  { code: "super_admin", name: "Super Admin", description: "Full system access", privilegeLevel: 100, permissions: [...ALL_PERMISSION_CODES], isSystem: true },
  {
    code: "admin", name: "Admin", description: "Manages employees, projects and company areas (cannot create Super Admins or change roles)",
    privilegeLevel: 80, isSystem: true,
    permissions: pick("users.view", "users.create", "users.update", "users.deactivate", "users.invite", "roles.view", "departments.view", "departments.manage", "teams.manage", "designations.manage", "projects.view", "projects.create", "projects.update", "projects.delete", "projects.manage_members", "tasks.view", "tasks.create", "tasks.assign", "tasks.update", "tasks.delete", "tasks.comment", "files.view", "files.upload", "files.download", "files.delete", "files.share", "channels.view", "channels.create", "channels.manage", "messages.send", "messages.moderate", "knowledge.view", "knowledge.create", "knowledge.update", "knowledge.delete", "announcements.manage", "meetings.view", "meetings.create", "meetings.update", "meetings.delete", "reports.view", "audit.view", "storage.view"),
  },
  {
    code: "department_head", name: "Department Head", description: "Manages their department's people, projects and tasks",
    privilegeLevel: 60, isSystem: true,
    permissions: pick("users.view", "departments.view", "projects.view", "projects.create", "projects.update", "projects.manage_members", "tasks.view", "tasks.create", "tasks.assign", "tasks.update", "tasks.comment", "files.view", "files.upload", "files.download", "files.share", "channels.view", "channels.create", "messages.send", "knowledge.view", "knowledge.create", "knowledge.update", "meetings.view", "meetings.create", "meetings.update", "reports.view"),
  },
  {
    code: "team_leader", name: "Team Leader", description: "Leads an assigned team",
    privilegeLevel: 40, isSystem: true,
    permissions: pick("users.view", "departments.view", "projects.view", "projects.create", "projects.update", "tasks.view", "tasks.create", "tasks.assign", "tasks.update", "tasks.comment", "files.view", "files.upload", "files.download", "channels.view", "channels.create", "messages.send", "knowledge.view", "knowledge.create", "meetings.view", "meetings.create", "meetings.update"),
  },
  {
    code: "employee", name: "Employee", description: "Standard employee access to assigned work",
    privilegeLevel: 20, isSystem: true,
    permissions: pick("departments.view", "projects.view", "tasks.view", "tasks.create", "tasks.comment", "files.view", "files.upload", "files.download", "channels.view", "messages.send", "knowledge.view", "knowledge.create", "meetings.view", "meetings.create", "meetings.update"),
  },
  {
    code: "guest", name: "Guest / External Collaborator", description: "Restricted to explicitly shared resources only",
    privilegeLevel: 10, isSystem: true,
    permissions: pick("projects.view", "tasks.view", "files.view", "files.download", "channels.view", "messages.send", "knowledge.view", "meetings.view"),
  },
];

export interface AuthUserContext {
  id: string;
  email: string;
  roleCode: string;
  roleId: string;
  privilegeLevel: number;
  permissions: string[];
  departmentId?: string | null;
  teamIds?: string[];
  status: string;
}

export const hasPermission = (u: AuthUserContext | undefined | null, ...codes: string[]) =>
  !!u && (u.roleCode === "super_admin" || codes.some((c) => u.permissions.includes(c)));

export const isSuperAdmin = (u?: AuthUserContext | null) => !!u && u.roleCode === "super_admin";
export const isAdminLike = (u?: AuthUserContext | null) => !!u && ["super_admin", "admin"].includes(u.roleCode);
