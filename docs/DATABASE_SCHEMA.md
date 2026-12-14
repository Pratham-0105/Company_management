# Database Schema (MongoDB / Mongoose)

Conventions: `_id` ObjectId everywhere; timestamps `createdAt/updatedAt` (explicit `Date.now` defaults); soft-delete via `deletedAt`/`archivedAt` unless a collection is naturally ephemeral (sessions/notifications). File **bytes are never stored in MongoDB** — only metadata + storage keys.

## Collections

### users — login identities
- Fields: `email` (unique, lowercase), `passwordHash` (select:false), `googleId` (unique sparse), `status` ∈ active|invited|suspended|deactivated|archived, `role` → roles, `lastLoginAt`, `notificationPrefs` (mixed subschema), timestamps.
- Indexes: `email` unique; `status`.
- Access: password hash never serialized; role/status changes are admin-only server-side. Deactivation revokes sessions, preserves the record.

### employeeProfiles — employee details (1:1 with users)
- Fields: `user` (unique) → users, `employeeCode` (unique sparse), `fullName`, `avatarUrl`, `avatarStorageKey`, `phone`, `department` → departments, `team` → teams, `designation` (free text) + `designationRef` → designations, `manager` → users, `joiningDate`, `skills[]`, `bio`, `timezone`.
- Indexes: `user` unique, `employeeCode` unique, `department`, `team`, text on fullName/skills.
- Access: self can edit name/phone/skills/bio/timezone/avatar only; org fields are admin-only (enforced in `PATCH /employees/:id`).

### roles / permissions
- roles: `name`, `code` (unique), `description`, `permissions[]` (codes), `privilegeLevel` 0–100, `isSystem`. Index: `code` unique.
- permissions: `code` (unique), `label`, `group` — DB mirror of the code catalog in `lib/permissions.ts`, seeded by `npm run seed`.
- Access: `roles.manage` to mutate; assign/create guarded by privilege level (see SECURITY.md). System roles cannot be deleted/renamed-code; roles in use cannot be deleted.

### departments / teams / designations
- departments: `name`, `code` (unique), `description`, `head` → users, `parent` → departments, `archivedAt`.
- teams: `name`, `department` → departments, `lead` → users, `description`, `archivedAt`. Index: `department`.
- designations: `name` (unique), `department` → departments, `level`.
- Access: readable by any active employee (directory); managed with `departments.manage` / `teams.manage` / `designations.manage`. Department archive blocked while employees/projects reference it.

### invitations
- Fields: `email`, `tokenHash` (SHA-256 of the one-time token; raw token shown once), `fullName`, `role`, `department`, `designation`, `manager`, `invitedBy`, `status` pending|accepted|expired|revoked, `expiresAt` (7 days), `acceptedAt`.
- Indexes: `email`, `status`.

### sessions
- Fields: `user` → users, `refreshTokenHash`, `expiresAt`, `revokedAt`, `ip`, `userAgent`, `lastUsedAt`.
- Indexes: `user`, `expiresAt`. Refresh tokens are stored only as SHA-256 hashes and rotated on use.

### passwordResetTokens (internal)
- Fields: `user`, `tokenHash`, `expiresAt` (1 h), `usedAt`. Single-use; reset revokes all sessions.

### conversations / conversationMembers / messages
- conversations: `type` dm|group, `name`, `description`, `avatarUrl`, `createdBy`, `admins[]`, `lastMessageAt`, `deletedAt`.
- conversationMembers: `conversation`, `user`, `lastReadAt`, `muted`, `joinedAt`; **unique** `{conversation,user}`.
- messages: `conversation`?, `channel`? (exactly one set), `sender`, `body` ≤10k, `attachments[]` → files, `replyTo` → messages, `clientId` (idempotency), `mentions[]`, `reactions[]` (bounded embeds `{user,emoji}`), `pinned`, `editedAt`, `deletedAt`.
- Indexes: `{conversation,createdAt:-1}`, `{channel,createdAt:-1}`, `{sender,clientId}` unique-sparse (partial), text on `body`.
- Access: membership required for read/write (server-side, incl. Socket.IO joins); search results only from member conversations/channels so snippets can't leak.

### channels / channelMembers
- channels: `name`, `slug` (unique), `description`, `type` public|private|department|project|announcement|general, `department`?, `project`?, `createdBy`, `moderators[]`, `archivedAt`.
- channelMembers: `channel`, `user`, `role` moderator|member, `lastReadAt`, `joinedAt`; unique `{channel,user}`.
- Access: public/general joinable; department channels joinable by that department; private/project by moderators/admins. Announcement channels postable only by moderators/admins.

### projects / projectMembers / milestones
- projects: `name`, `code` (unique), `description`, `owner` → users, `manager` → users, `department` → departments, `status` planning|active|on_hold|completed|archived, `priority`, `visibility` private|department|company, `startDate`, `targetDate`, `tags[]`, `archivedAt`, `createdBy`.
- projectMembers: `project`, `user`, `role` owner|manager|member|viewer, `addedBy`; unique `{project,user}`.
- milestones: `project`, `title`, `description`, `dueDate`, `status`, `completedAt`.
- Access: admins all; department heads their department's projects; others only membership (plus company-visibility projects read-only visibility, guests excluded). Progress is computed from tasks, not stored (no stale counters).

### tasks / taskComments / taskActivities
- tasks: `code` (unique), `title`, `description`, `project`?, `department`?, `assignees[]` → users, `createdBy`, `priority`, `status` backlog|todo|in_progress|in_review|blocked|completed|cancelled, `startDate`, `dueDate`, `estimatedHours`, `tags[]`, `checklist[]` (bounded embed `{title,done,assignee}`), `subtasks[]` (bounded embed `{title,status,assignee,dueDate}`), `dependencies[]` → tasks, `attachments[]` → files, `recurrence` none|daily|weekly|monthly, `completedAt/completedBy`, `deletedAt`.
- Indexes: `code` unique, `assignees`, `createdBy`, `project`, `department`, `status`, `priority`, `dueDate`, compound `{assignees,status,dueDate}`, text title/description/tags.
- taskComments: `task`, `author`, `body`, `mentions[]`.
- taskActivities: `task`, `actor`, `action`, `details` (mixed from/to), `createdAt` (indexed).
- Access: visibility filter in `lib/access.ts` (assignee/creator/project-member/department-head/team-leader/admin). Assignees may change status/checklist/subtasks/comments; full edits + reassignment need `tasks.update`/`tasks.assign`.

### folders / files / fileVersions / filePermissions
- folders: `name`, `parent` → folders, `createdBy`, `department`?, `project`?, `visibility` private|company|department|project, `isSystem`, `deletedAt`. Index `{parent,name}`.
- files: `name`, `originalName`, `mimeType`, `size`, `checksum` (SHA-256), `storageProvider`, `storageKey`, `folder` → folders, `uploadedBy` → users, `department`?, `project`?, `visibility`, `version`, `deletedAt`, `deletedBy`. Indexes: text `name`, `{folder,deletedAt,createdAt}`, `uploadedBy`, `visibility`, `deletedAt`.
- fileVersions: `file`, `version`, `storageProvider`, `storageKey`, `size`, `mimeType`, `checksum`, `uploadedBy`, `note`; unique `{file,version}`.
- filePermissions: `targetType` file|folder, `target`, `granteeType` user|department|project|company, `grantee`?, `access` view|download|edit|delete, `grantedBy`, `expiresAt`. Index `{targetType,target,granteeType,grantee}`.
- Rules: the uploader is provenance, not owner — files survive deactivation. Visibility + grants (incl. folder inheritance) decide access (`files.service.canAccessFile`). Download additionally requires the `files.download` permission or an explicit download+ grant. Purge deletes every version's object; trash is reversible.

### notifications
- Fields: `user` (recipient), `type`, `title`, `body`, `actor`?, `entityType`, `entityId`, `readAt`, `createdAt`. Index `{user,readAt,createdAt:-1}`. Created via `lib/notify` (honors per-user prefs; never notifies the actor).

### knowledgeDocuments / announcements
- knowledgeDocuments: `title`, `content` (Markdown), `kind` document|policy|sop|meeting_notes|announcement_doc|template, `department`?, `project`?, `tags[]`, `visibility` company|department|private, `createdBy`, `lastEditedBy`, `version`, `versionHistory[]` (capped at 20 entries), `archivedAt`. Text index title/content/tags.
- announcements: `title`, `body`, `author`, `audience` company|department, `department`?, `pinned`, `expiresAt`, `archivedAt`.

### auditLogs
- Fields: `actor`?, `actorEmail`, `action`, `entityType`, `entityId`, `metadata` (mixed), `ip`, `createdAt`. Indexes: `actor`, `action`, `entityType`, `createdAt`. Append-only from the API (no update/delete routes); readable with `audit.view` only.

### companySettings / integrations
- companySettings: singleton `{key:"company"}` — `companyName`, `logoUrl`, `supportEmail`, `uploadMaxMb`, `storageQuotaBytes` (0 = unlimited), `messageEditWindowMinutes`, `allowGoogleLogin`, `requireInviteApproval`, `fileRetentionDays`.
- integrations: `provider` (unique), `enabled`, `status`, `config` (non-secret only). Real secrets live exclusively in environment variables and are never returned by the API.

## Deletion & retention

- Soft-delete first everywhere user-facing (`deletedAt`/`archivedAt`); permanent purge only for files (with `files.delete`) and only from trash.
- Expired sessions/reset-tokens/invitations are treated as invalid on use; cleanup jobs can hard-delete rows past `expiresAt` safely.
- Archived projects/departments/teams/documents keep their history; nothing cascades destructively on employee deactivation.
