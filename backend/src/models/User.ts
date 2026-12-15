import { Schema, model, type Types } from "mongoose";
import { notificationPrefsDefault } from "../lib/auth.js";

export const USER_STATUSES = ["active", "invited", "suspended", "deactivated", "archived"] as const;

const userSchema = new Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
  passwordHash: { type: String, select: false },
  googleId: { type: String, unique: true, sparse: true },
  status: { type: String, enum: USER_STATUSES, default: "invited", index: true },
  role: { type: Schema.Types.ObjectId, ref: "Role", required: true },
  lastLoginAt: Date,
  lastActiveAt: Date,
  emailVerifiedAt: { type: Date, default: null },
  notificationPrefs: { type: Schema.Types.Mixed, default: () => ({ ...notificationPrefsDefault }) },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
export const User = model("User", userSchema);

const profileSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true, index: true },
  employeeCode: { type: String, unique: true, sparse: true, index: true },
  fullName: { type: String, required: true, trim: true, maxlength: 120 },
  avatarUrl: { type: String, default: "" },
  avatarStorageKey: { type: String, default: "" },
  phone: { type: String, default: "" },
  department: { type: Schema.Types.ObjectId, ref: "Department", default: null, index: true },
  team: { type: Schema.Types.ObjectId, ref: "Team", default: null, index: true },
  designation: { type: String, default: "" }, // free text + Designation record; designation != role
  designationRef: { type: Schema.Types.ObjectId, ref: "Designation", default: null },
  manager: { type: Schema.Types.ObjectId, ref: "User", default: null },
  joiningDate: Date,
  skills: { type: [String], default: [] },
  bio: { type: String, default: "", maxlength: 2000 },
  timezone: { type: String, default: "Asia/Kolkata" },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
profileSchema.index({ fullName: "text", skills: "text" });
export const EmployeeProfile = model("EmployeeProfile", profileSchema);

const sessionSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  refreshTokenHash: { type: String, required: true },
  expiresAt: { type: Date, required: true, index: true },
  revokedAt: { type: Date, default: null },
  ip: { type: String, default: "" },
  userAgent: { type: String, default: "" },
  lastUsedAt: { type: Date, default: Date.now },
  createdAt: { type: Date, default: Date.now },
});
export const Session = model("Session", sessionSchema);

const invitationSchema = new Schema({
  email: { type: String, required: true, lowercase: true, trim: true, index: true },
  tokenHash: { type: String, required: true },
  fullName: { type: String, default: "" },
  role: { type: Schema.Types.ObjectId, ref: "Role" },
  department: { type: Schema.Types.ObjectId, ref: "Department", default: null },
  designation: { type: String, default: "" },
  manager: { type: Schema.Types.ObjectId, ref: "User", default: null },
  invitedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  status: { type: String, enum: ["pending", "accepted", "expired", "revoked"], default: "pending", index: true },
  expiresAt: { type: Date, required: true },
  acceptedAt: Date,
  createdAt: { type: Date, default: Date.now },
});
export const Invitation = model("Invitation", invitationSchema);

const resetSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  tokenHash: { type: String, required: true, index: true },
  expiresAt: { type: Date, required: true },
  usedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});
export const PasswordResetToken = model("PasswordResetToken", resetSchema);

const verificationSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  tokenHash: { type: String, required: true, index: true },
  expiresAt: { type: Date, required: true },
  usedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});
export const EmailVerificationToken = model("EmailVerificationToken", verificationSchema);

export type Id = Types.ObjectId | string;
