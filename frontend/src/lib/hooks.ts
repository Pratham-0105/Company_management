import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import type { Department, EmployeeItem, Paged, ProjectItem, RoleItem } from "./types";
import { useDebouncedValue } from "./utils";

export function useDepartments() {
  return useQuery({ queryKey: ["departments"], queryFn: () => api.get<Department[]>("/api/departments"), staleTime: 60_000 });
}
export function useRoles() {
  return useQuery({ queryKey: ["roles"], queryFn: () => api.get<RoleItem[]>("/api/roles"), staleTime: 60_000 });
}
export function useEmployees(search = "", limit = 100) {
  const q = useDebouncedValue(search.trim(), 300);
  return useQuery({
    queryKey: ["employees", q, limit],
    queryFn: () => api.get<Paged<EmployeeItem>>(`/api/employees?limit=${limit}${q ? `&search=${encodeURIComponent(q)}` : ""}`),
    staleTime: 30_000,
  });
}
export function useAllProjects(limit = 100) {
  return useQuery({ queryKey: ["projects", "all", limit], queryFn: () => api.get<Paged<ProjectItem>>(`/api/projects?limit=${limit}`), staleTime: 30_000 });
}
export interface TeamItem { id: string; name: string; department: string | null; lead: string | null; description: string }
export function useTeams() {
  return useQuery({ queryKey: ["teams"], queryFn: () => api.get<TeamItem[]>("/api/teams"), staleTime: 60_000 });
}
export interface DesignationItem { id: string; name: string; department: string | null; level: number }
export function useDesignations() {
  return useQuery({ queryKey: ["designations"], queryFn: () => api.get<DesignationItem[]>("/api/designations"), staleTime: 60_000 });
}
export const deptName = (v: string | { id: string; name: string } | null | undefined, depts?: Department[]): string => {
  if (!v) return "—";
  if (typeof v === "object") return v.name;
  return depts?.find((d) => d.id === v)?.name ?? "—";
};
