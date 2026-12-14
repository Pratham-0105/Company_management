import { connectDb, disconnectDb } from "../config/database.js";
import { env } from "../config/env.js";
import { hashPassword } from "../lib/auth.js";
import { PERMISSIONS, SYSTEM_ROLES } from "../lib/permissions.js";
import { PermissionDoc, Role } from "../models/Role.js";
import { Department, Designation } from "../models/Organization.js";
import { CompanySettings } from "../models/System.js";
import { Channel, ChannelMember } from "../models/Communication.js";
import { EmployeeProfile, User } from "../models/User.js";
import { ensureDefaultFolders } from "../modules/files/files.service.js";
import { getStorage } from "../services/storage/index.js";

async function main() {
  const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? "").toLowerCase().trim();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? "";
  const adminName = process.env.SEED_ADMIN_NAME ?? "Company Admin";
  if (!adminEmail || !adminPassword || adminPassword.length < 8) {
    console.error("SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (min 8 chars) must be set in backend/.env — see .env.example");
    process.exit(1);
  }
  if (adminPassword.includes("change-me")) {
    console.error("Refusing to seed with the placeholder password. Set a real SEED_ADMIN_PASSWORD in backend/.env (it is gitignored).");
    process.exit(1);
  }
  await connectDb();
  // Permissions catalog (DB-backed mirror of the code catalog)
  for (const p of PERMISSIONS) await PermissionDoc.updateOne({ code: p.code }, { $set: { label: p.label, group: p.group } }, { upsert: true });
  // System roles (refreshed to catalog on every seed; user-created custom roles untouched)
  const roleByCode = new Map<string, string>();
  for (const r of SYSTEM_ROLES) {
    const doc = await Role.findOneAndUpdate(
      { code: r.code },
      { $set: { name: r.name, description: r.description, privilegeLevel: r.privilegeLevel, permissions: r.permissions, isSystem: true, updatedAt: new Date() } },
      { upsert: true, new: true },
    );
    roleByCode.set(r.code, String(doc._id));
  }
  // Departments + designations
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
    ["HR Executive", "hr", 30], ["Accountant", "finance", 30], ["Team Lead", "engineering", 50],
  ];
  for (const [name, dept, level] of designations) {
    await Designation.updateOne({ name }, { $set: { department: deptByCode.get(dept), level } }, { upsert: true });
  }
  await CompanySettings.updateOne({ key: "company" }, { $setOnInsert: { key: "company", companyName: "Company Workspace", uploadMaxMb: env.maxFileMb } }, { upsert: true });
  // Super Admin
  const superRoleId = roleByCode.get("super_admin")!;
  let admin = await User.findOne({ email: adminEmail }).lean();
  if (!admin) {
    admin = await User.create({ email: adminEmail, passwordHash: await hashPassword(adminPassword), status: "active", role: superRoleId });
    await EmployeeProfile.create({ user: admin._id, fullName: adminName, employeeCode: "EMP-ADMIN01", department: deptByCode.get("engineering"), designation: "Administrator", joiningDate: new Date() });
    console.log(`[seed] Super Admin created: ${adminEmail}`);
  } else {
    await User.updateOne({ _id: admin._id }, { role: superRoleId, status: "active" });
    const prof = await EmployeeProfile.findOne({ user: admin._id });
    if (!prof) await EmployeeProfile.create({ user: admin._id, fullName: adminName, employeeCode: "EMP-ADMIN01", department: deptByCode.get("engineering"), designation: "Administrator", joiningDate: new Date() });
    console.log(`[seed] Super Admin already existed, role/status ensured: ${adminEmail}`);
  }
  const adminId = String(admin._id);
  // Default folders + channels
  await ensureDefaultFolders(adminId);
  for (const [name, type] of [["general", "general"], ["announcements", "announcement"]] as const) {
    const slug = name;
    let ch = await Channel.findOne({ slug }).lean();
    if (!ch) {
      ch = await Channel.create({ name, slug, description: type === "general" ? "Company-wide general channel" : "Official announcements (moderators post)", type, createdBy: adminId, moderators: [adminId] });
    }
    await ChannelMember.updateOne({ channel: ch._id, user: adminId }, { $setOnInsert: { joinedAt: new Date(), role: "moderator" } }, { upsert: true });
  }
  const health = await getStorage().health();
  console.log(`[seed] storage provider '${env.storageProvider}' healthy: ${health.ok}`);
  console.log("[seed] done. Log in with SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD.");
  await disconnectDb();
}
main().catch(async (e) => { console.error(e); await disconnectDb().catch(() => undefined); process.exit(1); });
