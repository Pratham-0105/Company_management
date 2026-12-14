import { Schema, model } from "mongoose";

const roleSchema = new Schema({
  name: { type: String, required: true, trim: true },
  code: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
  description: { type: String, default: "" },
  permissions: { type: [String], default: [] },
  privilegeLevel: { type: Number, default: 20, min: 0, max: 100 },
  isSystem: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
export const Role = model("Role", roleSchema);

const permissionSchema = new Schema({
  code: { type: String, required: true, unique: true, index: true },
  label: { type: String, required: true },
  group: { type: String, default: "Other" },
});
export const PermissionDoc = model("Permission", permissionSchema);
