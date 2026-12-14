import { EmployeeProfile, User } from "../models/User.js";

export interface UserSummary { id: string; fullName: string; email: string; avatarUrl: string }

export async function userSummaryMap(ids: (string | null | undefined)[]): Promise<Map<string, UserSummary>> {
  const clean = [...new Set(ids.filter(Boolean).map(String))];
  const map = new Map<string, UserSummary>();
  if (!clean.length) return map;
  const [users, profiles] = await Promise.all([
    User.find({ _id: { $in: clean } }).select("email").lean(),
    EmployeeProfile.find({ user: { $in: clean } }).select("user fullName avatarUrl").lean(),
  ]);
  const profByUser = new Map(profiles.map((p) => [String(p.user), p]));
  for (const u of users) {
    const p = profByUser.get(String(u._id));
    map.set(String(u._id), { id: String(u._id), fullName: p?.fullName ?? u.email.split("@")[0], email: u.email, avatarUrl: p?.avatarUrl ?? "" });
  }
  return map;
}
export async function userSummary(id: string | null | undefined): Promise<UserSummary | null> {
  if (!id) return null;
  const m = await userSummaryMap([String(id)]);
  return m.get(String(id)) ?? null;
}
export const withSummary = (rawId: unknown, map: Map<string, UserSummary>) => {
  if (!rawId) return null;
  const id = String((rawId as any)._id ?? rawId);
  return map.get(id) ?? { id, fullName: (rawId as any).email?.split("@")[0] ?? "User", email: (rawId as any).email ?? "", avatarUrl: "" };
};
