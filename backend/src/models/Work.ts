import { Schema, model } from "mongoose";

export const PROJECT_STATUSES = ["planning", "active", "on_hold", "completed", "archived"] as const;
export const TASK_STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "completed", "cancelled"] as const;
export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;

const projectSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 200 },
  code: { type: String, unique: true, sparse: true, uppercase: true, trim: true },
  description: { type: String, default: "" },
  owner: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  manager: { type: Schema.Types.ObjectId, ref: "User", default: null },
  department: { type: Schema.Types.ObjectId, ref: "Department", default: null, index: true },
  status: { type: String, enum: PROJECT_STATUSES, default: "planning", index: true },
  priority: { type: String, enum: [...TASK_PRIORITIES], default: "medium" },
  visibility: { type: String, enum: ["private", "department", "company"], default: "private" },
  startDate: Date,
  targetDate: Date,
  tags: { type: [String], default: [] },
  archivedAt: { type: Date, default: null },
  createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
projectSchema.index({ name: "text", description: "text" });
export const Project = model("Project", projectSchema);

const projectMemberSchema = new Schema({
  project: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
  user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  role: { type: String, enum: ["owner", "manager", "member", "viewer"], default: "member" },
  addedBy: { type: Schema.Types.ObjectId, ref: "User" },
  createdAt: { type: Date, default: Date.now },
});
projectMemberSchema.index({ project: 1, user: 1 }, { unique: true });
export const ProjectMember = model("ProjectMember", projectMemberSchema);

const milestoneSchema = new Schema({
  project: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
  title: { type: String, required: true, trim: true },
  description: { type: String, default: "" },
  dueDate: Date,
  status: { type: String, enum: ["pending", "in_progress", "completed", "missed"], default: "pending" },
  completedAt: Date,
  createdAt: { type: Date, default: Date.now },
});
export const Milestone = model("Milestone", milestoneSchema);

const checklistItem = new Schema({
  title: { type: String, required: true },
  done: { type: Boolean, default: false },
  assignee: { type: Schema.Types.ObjectId, ref: "User", default: null },
}, { _id: true });
const subtask = new Schema({
  title: { type: String, required: true },
  status: { type: String, enum: TASK_STATUSES, default: "todo" },
  assignee: { type: Schema.Types.ObjectId, ref: "User", default: null },
  dueDate: Date,
}, { _id: true });

const taskSchema = new Schema({
  code: { type: String, unique: true, sparse: true, index: true },
  title: { type: String, required: true, trim: true, maxlength: 300 },
  description: { type: String, default: "" },
  project: { type: Schema.Types.ObjectId, ref: "Project", default: null, index: true },
  department: { type: Schema.Types.ObjectId, ref: "Department", default: null, index: true },
  assignees: [{ type: Schema.Types.ObjectId, ref: "User", index: true }],
  createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  priority: { type: String, enum: TASK_PRIORITIES, default: "medium", index: true },
  status: { type: String, enum: TASK_STATUSES, default: "todo", index: true },
  startDate: Date,
  dueDate: { type: Date, index: true },
  estimatedHours: { type: Number, default: 0 },
  tags: { type: [String], default: [] },
  checklist: { type: [checklistItem], default: [] },
  subtasks: { type: [subtask], default: [] },
  dependencies: [{ type: Schema.Types.ObjectId, ref: "Task" }],
  attachments: [{ type: Schema.Types.ObjectId, ref: "FileRecord" }],
  recurrence: { type: String, enum: ["none", "daily", "weekly", "monthly"], default: "none" },
  completedAt: Date,
  completedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  deletedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
taskSchema.index({ title: "text", description: "text", tags: "text" });
taskSchema.index({ assignees: 1, status: 1, dueDate: 1 });
export const Task = model("Task", taskSchema);

const taskCommentSchema = new Schema({
  task: { type: Schema.Types.ObjectId, ref: "Task", required: true, index: true },
  author: { type: Schema.Types.ObjectId, ref: "User", required: true },
  body: { type: String, required: true, maxlength: 10000 },
  mentions: [{ type: Schema.Types.ObjectId, ref: "User" }],
  createdAt: { type: Date, default: Date.now },
});
export const TaskComment = model("TaskComment", taskCommentSchema);

const taskActivitySchema = new Schema({
  task: { type: Schema.Types.ObjectId, ref: "Task", required: true, index: true },
  actor: { type: Schema.Types.ObjectId, ref: "User", default: null },
  action: { type: String, required: true },
  details: { type: Schema.Types.Mixed, default: {} },
  createdAt: { type: Date, default: Date.now, index: true },
});
export const TaskActivity = model("TaskActivity", taskActivitySchema);
