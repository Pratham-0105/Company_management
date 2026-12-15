import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, IS_DESKTOP, clearDesktopTokens, getDesktopToken, setDesktopTokens } from "../lib/api";
import { connectSocket, disconnectSocket } from "../lib/socket";
import type { CurrentUser } from "../lib/types";

interface AuthState {
  user: CurrentUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<CurrentUser>;
  loginWithGoogleToken: (idToken: string) => Promise<CurrentUser>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<CurrentUser | null>;
  setUser: (u: CurrentUser | null) => void;
  hasPermission: (...codes: string[]) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async (): Promise<CurrentUser | null> => {
    try {
      // Desktop: validate the stored Bearer token first (api layer auto-refreshes on 401 via the stored refresh token).
      if (IS_DESKTOP && getDesktopToken()) {
        const me = await api.get<{ user: CurrentUser }>("/api/auth/me");
        setUser(me.user);
        return me.user;
      }
      const data = await api.post<{ user: CurrentUser; accessToken?: string; refreshToken?: string }>("/api/auth/refresh", IS_DESKTOP ? { refreshToken: "" } : undefined);
      if (IS_DESKTOP) setDesktopTokens(data.accessToken ?? null, data.refreshToken ?? null);
      setUser(data.user);
      return data.user;
    } catch {
      if (IS_DESKTOP) clearDesktopTokens();
      setUser(null);
      return null;
    }
  }, []);

  useEffect(() => {
    refreshUser().finally(() => setLoading(false));
  }, [refreshUser]);

  useEffect(() => {
    if (user) connectSocket();
    else disconnectSocket();
  }, [user?.id]); // reconnect per identity change

  const login = useCallback(async (email: string, password: string) => {
    const data = await api.post<{ user: CurrentUser; accessToken?: string; refreshToken?: string }>("/api/auth/login", { email, password });
    if (IS_DESKTOP) setDesktopTokens(data.accessToken ?? null, data.refreshToken ?? null);
    setUser(data.user);
    return data.user;
  }, []);

  const loginWithGoogleToken = useCallback(async (idToken: string) => {
    const data = await api.post<{ user: CurrentUser; accessToken?: string; refreshToken?: string }>("/api/auth/google", { idToken });
    if (IS_DESKTOP) setDesktopTokens(data.accessToken ?? null, data.refreshToken ?? null);
    setUser(data.user);
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    try { await api.post("/api/auth/logout", IS_DESKTOP ? { refreshToken: "" } : undefined); } catch { /* already out */ }
    if (IS_DESKTOP) clearDesktopTokens();
    disconnectSocket();
    setUser(null);
  }, []);

  const hasPermission = useCallback((...codes: string[]) => {
    if (!user) return false;
    if (user.role?.code === "super_admin") return true;
    return codes.some((c) => user.permissions.includes(c));
  }, [user]);

  return <AuthContext.Provider value={{ user, loading, login, loginWithGoogleToken, logout, refreshUser, setUser, hasPermission }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
