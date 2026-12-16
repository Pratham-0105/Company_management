import { Schema, model } from "mongoose";

const notificationSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  type: { type: String, required: true, index: true },
  title: { type: String, required: true },
  body: { type: String, default: "" },
  actor: { type: Schema.Types.ObjectId, ref: "User", default: null },
  entityType: { type: String, default: "" },
  entityId: { type: String, default: "" },
  readAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now, index: true },
});
notificationSchema.index({ user: 1, readAt: 1, createdAt: -1 });
export const Notification = model("Notification", notificationSchema);

const knowledgeVersion = new Schema({
  version: { type: Number, required: true },
  title: { type: String, default: "" },
  editedBy: { type: Schema.Types.ObjectId, ref: "User" },
  editedAt: { type: Date, default: Date.now },
}, { _id: true });

const knowledgeSchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 300 },
  content: { type: String, default: "" }, // markdown
  kind: { type: String, enum: ["document", "policy", "sop", "meeting_notes", "announcement_doc", "template"], default: "document" },
  department: { type: Schema.Types.ObjectId, ref: "Department", default: null, index: true },
  project: { type: Schema.Types.ObjectId, ref: "Project", default: null },
  tags: { type: [String], default: [] },
  visibility: { type: String, enum: ["company", "department", "private"], default: "company", index: true },
  createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  lastEditedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  version: { type: Number, default: 1 },
  versionHistory: { type: [knowledgeVersion], default: [] },
  archivedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
knowledgeSchema.index({ title: "text", content: "text", tags: "text" });
export const KnowledgeDocument = model("KnowledgeDocument", knowledgeSchema);

const announcementSchema = new Schema({
  title: { type: String, required: true, maxlength: 300 },
  body: { type: String, required: true, maxlength: 20000 },
  author: { type: Schema.Types.ObjectId, ref: "User", required: true },
  audience: { type: String, enum: ["company", "department"], default: "company" },
  department: { type: Schema.Types.ObjectId, ref: "Department", default: null },
  pinned: { type: Boolean, default: false },
  expiresAt: Date,
  archivedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now, index: true },
});
export const Announcement = model("Announcement", announcementSchema);

const auditSchema = new Schema({
  actor: { type: Schema.Types.ObjectId, ref: "User", default: null, index: true },
  actorEmail: { type: String, default: "" },
  action: { type: String, required: true, index: true },
  entityType: { type: String, default: "", index: true },
  entityId: { type: String, default: "" },
  metadata: { type: Schema.Types.Mixed, default: {} },
  ip: { type: String, default: "" },
  createdAt: { type: Date, default: Date.now, index: true },
});
export const AuditLog = model("AuditLog", auditSchema);

const settingsSchema = new Schema({
  key: { type: String, default: "company", unique: true },
  companyName: { type: String, default: "Company Workspace" },
  logoUrl: { type: String, default: "" },
  supportEmail: { type: String, default: "" },
  uploadMaxMb: { type: Number, default: 25 },
  storageQuotaBytes: { type: Number, default: 0 }, // 0 = unlimited (provider total unknown)
  messageEditWindowMinutes: { type: Number, default: 15 },
  allowGoogleLogin: { type: Boolean, default: true },
  requireInviteApproval: { type: Boolean, default: false },
  fileRetentionDays: { type: Number, default: 30 },
  // Emails an admin has manually added as Google OAuth test users (Testing mode has no API for this).
  googleTestUsersConfirmed: { type: [String], default: [] },
  updatedAt: { type: Date, default: Date.now },
});
export const CompanySettings = model("CompanySettings", settingsSchema);

const integrationSchema = new Schema({
  provider: { type: String, required: true, unique: true },
  enabled: { type: Boolean, default: false },
  status: { type: String, default: "not_configured" },
  config: { type: Schema.Types.Mixed, default: {} }, // non-secret config only
  updatedAt: { type: Date, default: Date.now },
});
export const Integration = model("Integration", integrationSchema);
