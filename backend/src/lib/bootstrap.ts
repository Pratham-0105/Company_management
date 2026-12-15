import { hashPassword } from "./auth.js";
import { PERMISSIONS, SYSTEM_ROLES } from "./permissions.js";
import { PermissionDoc, Role } from "../models/Role.js";
import { Department, Designation } from "../models/Organization.js";
import { CompanySettings } from "../models/System.js";
import { Channel, ChannelMember } from "../models/Communication.js";
import { EmployeeProfile, User } from "../models/User.js";
import { ensureDefaultFolders } from "../modules/files/files.service.js";
import { env } from "../config/env.js";

/**
 * Idempotent first-boot setup: permission catalog, system roles, starter
 * departments/designations, company settings, Super Admin (from env),
 * default folder tree and general/announcement channels.
 * Used by `npm run seed` and by the server when AUTO_SEED=true (PaaS deploys
 * like Render's free tier have no shell to run the seed script manually).
 * Safe to run repeatedly: existing records are updated in place, and the
 * Super Admin password is only applied when the account is first created.
 */
export async function ensureBootstrap(opts: { adminEmail: string; adminPassword: string; adminName?: string }): Promise<{ adminEmail: string; created: boolean }> {
  const adminEmail = opts.adminEmail.toLowerCase().trim();
  const adminName = opts.adminName ?? "Company Admin";

  for (const p of PERMISSIONS) await PermissionDoc.updateOne({ code: p.code }, { $set: { label: p.label, group: p.group } }, { upsert: true });

  const roleByCode = new Map<string, string>();
  for (const r of SYSTEM_ROLES) {
    const doc = await Role.findOneAndUpdate(
      { code: r.code },
      { $set: { name: r.name, description: r.description, privilegeLevel: r.privilegeLevel, permissions: r.permissions, isSystem: true, updatedAt: new Date() } },
      { upsert: true, new: true },
    );
    roleByCode.set(r.code, String(doc._id));
  }

  const deptSeeds = [
    ["Engineering", "engineering"], ["Marketing", "marketing"], ["Sales", "sales"], ["Human Resources", "hr"], ["Finance", "finance"],
  ] as const;
  const deptByCode = new Map<string, string>();
  for (const [name, code] of deptSeeds) {
    const d = await Department.findOneAndUpdate({ code }, { $set: { name } }, { upsert: true, new: true });
    deptByCode.set(code, String(d._id));
  }
  const designations: [string, string, number][] = [
    ["Flutter Developer", "engineering", 30], ["Software Engineer", "engineering", 30], ["Engineering Manager", "engineering", 60],
    ["Product Designer", "engineering", 30], ["Marketing Executive", "marketing", 30], ["Sales Executive", "sales", 30],
    ["HR Executive", "hr", 30], ["Accountant", "finance", 30], ["Team Lead", "engineering", 50], ["Administrator", "engineering", 80],
  ];
  for (const [name, dept, level] of designations) {
    await Designation.updateOne({ name }, { $set: { department: deptByCode.get(dept), level } }, { upsert: true });
  }

  await CompanySettings.updateOne({ key: "company" }, { $setOnInsert: { key: "company", companyName: "Company Workspace", uploadMaxMb: env.maxFileMb } }, { upsert: true });

  const superRoleId = roleByCode.get("super_admin")!;
  let admin = await User.findOne({ email: adminEmail }).lean();
  let created = false;
  if (!admin) {
    admin = await User.create({ email: adminEmail, passwordHash: await hashPassword(opts.adminPassword), status: "active", role: superRoleId, emailVerifiedAt: new Date() });
    await EmployeeProfile.create({ user: admin._id, fullName: adminName, employeeCode: "EMP-ADMIN01", department: deptByCode.get("engineering"), designation: "Administrator", joiningDate: new Date() });
    created = true;
  } else {
    await User.updateOne({ _id: admin._id }, { role: superRoleId });
    if (admin.status !== "active") await User.updateOne({ _id: admin._id }, { status: "active" });
    const prof = await EmployeeProfile.findOne({ user: admin._id });
    if (!prof) await EmployeeProfile.create({ user: admin._id, fullName: adminName, employeeCode: "EMP-ADMIN01", department: deptByCode.get("engineering"), designation: "Administrator", joiningDate: new Date() });
  }
  const adminId = String(admin._id);

  await ensureDefaultFolders(adminId);
  for (const [name, type] of [["general", "general"], ["announcements", "announcement"]] as const) {
    let ch = await Channel.findOne({ slug: name }).lean();
    if (!ch) {
      ch = await Channel.create({ name, slug: name, description: type === "general" ? "Company-wide general channel" : "Official announcements (moderators post)", type, createdBy: adminId, moderators: [adminId] });
    }
    await ChannelMember.updateOne({ channel: ch._id, user: adminId }, { $setOnInsert: { joinedAt: new Date(), role: "moderator" } }, { upsert: true });
  }
  return { adminEmail, created };
}

export function bootstrapEnv(): { adminEmail: string; adminPassword: string; adminName: string } | null {
  const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? "").toLowerCase().trim();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? "";
  if (!adminEmail || !adminPassword || adminPassword.length < 8 || adminPassword.includes("change-me")) return null;
  return { adminEmail, adminPassword, adminName: process.env.SEED_ADMIN_NAME ?? "Company Admin" };
}
