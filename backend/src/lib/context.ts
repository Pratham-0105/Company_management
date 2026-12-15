import { EmployeeProfile, User } from "../models/User.js";
import { Role } from "../models/Role.js";
import type { AuthUserContext } from "./permissions.js";

export async function loadAuthContext(userId: string): Promise<AuthUserContext | null> {
  const user = await User.findById(userId).lean();
  if (!user) return null;
  const role = await Role.findById(user.role).lean();
  const profile = await EmployeeProfile.findOne({ user: user._id }).lean();
  if (!role) return null;
  return {
    id: String(user._id),
    email: user.email,
    roleCode: role.code,
    roleId: String(role._id),
    privilegeLevel: role.privilegeLevel,
    permissions: role.permissions ?? [],
    departmentId: profile?.department ? String(profile.department) : null,
    status: user.status,
  };
}

export async function serializeUser(userId: string) {
  const user = await User.findById(userId).lean();
  if (!user) return null;
  const [role, profile] = await Promise.all([
    Role.findById(user.role).lean(),
    EmployeeProfile.findOne({ user: user._id })
      .populate("department", "name code").populate("team", "name").populate("manager", "email").lean(),
  ]);
  // manager name resolution (populate only gives email; fetch profile name)
  let managerName = "";
  if (profile?.manager) {
    const mp = await EmployeeProfile.findOne({ user: (profile.manager as any)._id ?? profile.manager }).lean();
    managerName = mp?.fullName ?? "";
    (profile as any).manager = { ...(profile.manager as any), fullName: managerName };
  }
  const fullName = profile?.fullName ?? user.email.split("@")[0];
  return {
    id: String(user._id),
    email: user.email,
    fullName,
    name: fullName,
    status: user.status,
    avatarUrl: profile?.avatarUrl ?? "",
    role: role ? { id: String(role._id), name: role.name, code: role.code, privilegeLevel: role.privilegeLevel, permissions: role.permissions } : null,
    permissions: role?.permissions ?? [],
    profile: profile ? {
      id: String(profile._id), employeeCode: profile.employeeCode ?? "", phone: profile.phone ?? "",
      department: profile.department ?? null, team: profile.team ?? null,
      designation: profile.designation ?? "", manager: profile.manager ?? null,
      joiningDate: profile.joiningDate ?? null, skills: profile.skills ?? [], bio: profile.bio ?? "",
      timezone: profile.timezone ?? "Asia/Kolkata",
    } : null,
    notificationPrefs: user.notificationPrefs ?? {},
    emailVerifiedAt: (user as any).emailVerifiedAt ?? null,
    lastLoginAt: user.lastLoginAt ?? null,
    createdAt: user.createdAt,
  };
}
export const userLean = (id: string) => User.findById(id).lean();
