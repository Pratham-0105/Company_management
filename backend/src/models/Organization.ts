import { Schema, model } from "mongoose";

const departmentSchema = new Schema({
  name: { type: String, required: true, trim: true },
  code: { type: String, required: true, unique: true, lowercase: true, trim: true },
  description: { type: String, default: "" },
  head: { type: Schema.Types.ObjectId, ref: "User", default: null },
  parent: { type: Schema.Types.ObjectId, ref: "Department", default: null },
  archivedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
export const Department = model("Department", departmentSchema);

const teamSchema = new Schema({
  name: { type: String, required: true, trim: true },
  department: { type: Schema.Types.ObjectId, ref: "Department", default: null, index: true },
  lead: { type: Schema.Types.ObjectId, ref: "User", default: null },
  description: { type: String, default: "" },
  archivedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});
export const Team = model("Team", teamSchema);

const designationSchema = new Schema({
  name: { type: String, required: true, trim: true, unique: true },
  department: { type: Schema.Types.ObjectId, ref: "Department", default: null },
  level: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
});
export const Designation = model("Designation", designationSchema);
