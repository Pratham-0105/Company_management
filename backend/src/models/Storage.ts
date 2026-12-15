import { Schema, model } from "mongoose";

const folderSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 255 },
  parent: { type: Schema.Types.ObjectId, ref: "Folder", default: null, index: true },
  createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  department: { type: Schema.Types.ObjectId, ref: "Department", default: null, index: true },
  project: { type: Schema.Types.ObjectId, ref: "Project", default: null, index: true },
  visibility: { type: String, enum: ["private", "company", "department", "project"], default: "company" },
  isSystem: { type: Boolean, default: false },
  deletedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
folderSchema.index({ parent: 1, name: 1 });
export const Folder = model("Folder", folderSchema);

const fileSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 255 },
  originalName: { type: String, required: true },
  mimeType: { type: String, default: "application/octet-stream" },
  size: { type: Number, required: true },
  checksum: { type: String, default: "" },
  storageProvider: { type: String, required: true },
  storageKey: { type: String, required: true },
  pdfPages: { type: Number, default: 0 },
  folder: { type: Schema.Types.ObjectId, ref: "Folder", default: null, index: true },
  uploadedBy: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  department: { type: Schema.Types.ObjectId, ref: "Department", default: null, index: true },
  project: { type: Schema.Types.ObjectId, ref: "Project", default: null, index: true },
  visibility: { type: String, enum: ["private", "company", "department", "project"], default: "private", index: true },
  version: { type: Number, default: 1 },
  deletedAt: { type: Date, default: null, index: true },
  deletedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  purgedAt: { type: Date, default: null }, // set when bytes were removed by retention sweep (record kept for audit)
  createdAt: { type: Date, default: Date.now, index: true },
  updatedAt: { type: Date, default: Date.now },
});
fileSchema.index({ name: "text" });
fileSchema.index({ folder: 1, deletedAt: 1, createdAt: -1 });
export const FileRecord = model("FileRecord", fileSchema);

const fileVersionSchema = new Schema({
  file: { type: Schema.Types.ObjectId, ref: "FileRecord", required: true, index: true },
  version: { type: Number, required: true },
  storageProvider: { type: String, required: true },
  storageKey: { type: String, required: true },
  size: { type: Number, required: true },
  mimeType: { type: String, default: "" },
  checksum: { type: String, default: "" },
  uploadedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  note: { type: String, default: "" },
  createdAt: { type: Date, default: Date.now },
});
fileVersionSchema.index({ file: 1, version: -1 }, { unique: true });
export const FileVersion = model("FileVersion", fileVersionSchema);

const filePermissionSchema = new Schema({
  targetType: { type: String, enum: ["file", "folder"], required: true, index: true },
  target: { type: Schema.Types.ObjectId, required: true, index: true },
  granteeType: { type: String, enum: ["user", "department", "project", "company"], required: true },
  grantee: { type: Schema.Types.ObjectId, default: null },
  access: { type: String, enum: ["view", "download", "edit", "delete"], default: "view" },
  grantedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  expiresAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});
filePermissionSchema.index({ targetType: 1, target: 1, granteeType: 1, grantee: 1 });
export const FilePermission = model("FilePermission", filePermissionSchema);
