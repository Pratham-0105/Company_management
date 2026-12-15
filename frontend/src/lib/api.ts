// In production the backend serves this SPA same-origin (see Dockerfile), so an
// empty base means "relative to the current origin". In dev, .env.local points at the API port.
const configured = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "");
export const API_BASE = configured || (import.meta.env.DEV ? "http://localhost:5050" : "");

/** Desktop (Tauri) mode: webview origins can't rely on cross-site cookies, so
 *  the app uses Bearer tokens stored in the webview's local storage instead.
 *  The backend API is identical (same Bearer support as mobile). */
export const IS_DESKTOP = (import.meta.env.VITE_DESKTOP as string | undefined) === "true";
const ACCESS_KEY = "cw_desktop_access";
const REFRESH_KEY = "cw_desktop_refresh";
export function getDesktopToken(): string | null {
  try { return localStorage.getItem(ACCESS_KEY); } catch { return null; }
}
export function getDesktopRefresh(): string | null {
  try { return localStorage.getItem(REFRESH_KEY); } catch { return null; }
}
export function setDesktopTokens(access?: string | null, refresh?: string | null) {
  try {
    if (access) localStorage.setItem(ACCESS_KEY, access);
    if (refresh) localStorage.setItem(REFRESH_KEY, refresh);
  } catch { /* storage unavailable */ }
}
export function clearDesktopTokens() {
  try { localStorage.removeItem(ACCESS_KEY); localStorage.removeItem(REFRESH_KEY); } catch { /* ignore */ }
}

export class ApiError extends Error {
  status: number; code: string; details?: unknown;
  constructor(message: string, status: number, code = "ERROR", details?: unknown) {
    super(message); this.status = status; this.code = code; this.details = details;
  }
}

let refreshPromise: Promise<boolean> | null = null;
async function tryRefresh(): Promise<boolean> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        if (IS_DESKTOP) {
          const rt = getDesktopRefresh();
          if (!rt) return false;
          const res = await fetch(`${API_BASE}/api/auth/refresh`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-client": "desktop" },
            body: JSON.stringify({ refreshToken: rt }),
          });
          if (!res.ok) return false;
          const payload = await res.json().catch(() => null);
          setDesktopTokens(payload?.data?.accessToken ?? null, payload?.data?.refreshToken ?? null);
          return true;
        }
        const res = await fetch(`${API_BASE}/api/auth/refresh`, { method: "POST", credentials: "include", headers: { "x-csrf-protection": "1" } });
        return res.ok;
      } catch { return false; }
    })().finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

const AUTH_PATHS = ["/api/auth/login", "/api/auth/refresh", "/api/auth/google", "/api/auth/accept-invite"];

interface RequestOpts {
  method?: string; body?: unknown; form?: FormData; raw?: boolean; retryAuth?: boolean;
}

export async function apiRequest<T = any>(path: string, opts: RequestOpts = {}): Promise<T> {
  const method = opts.method ?? "GET";
  const headers: Record<string, string> = {};
  if (method !== "GET") headers["x-csrf-protection"] = "1";
  if (IS_DESKTOP) {
    headers["x-client"] = "desktop";
    const tok = getDesktopToken();
    if (tok) headers.Authorization = `Bearer ${tok}`;
  }
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opts.body); }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { method, headers, credentials: "include", body });
  } catch {
    throw new ApiError("Cannot reach the server. Check that the backend is running.", 0, "NETWORK_ERROR");
  }

  if (res.status === 401 && opts.retryAuth !== false && !AUTH_PATHS.some((p) => path.startsWith(p))) {
    const refreshed = await tryRefresh();
    if (refreshed) return apiRequest<T>(path, { ...opts, retryAuth: false });
  }

  if (opts.raw) {
    if (!res.ok) throw await toApiError(res);
    return res as T;
  }

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || payload.success === false) {
    const err = payload?.error ?? {};
    throw new ApiError(err.message ?? (res.status === 401 ? "Session expired. Please sign in again." : "Request failed"), res.status, err.code ?? "ERROR", err.details);
  }
  return payload.data as T;
}

async function toApiError(res: Response): Promise<ApiError> {
  const payload = await res.json().catch(() => ({}));
  const err = payload?.error ?? {};
  return new ApiError(err.message ?? `Request failed (${res.status})`, res.status, err.code ?? "ERROR", err.details);
}

export const api = {
  get: <T = any>(path: string) => apiRequest<T>(path),
  post: <T = any>(path: string, body?: unknown) => apiRequest<T>(path, { method: "POST", body }),
  patch: <T = any>(path: string, body?: unknown) => apiRequest<T>(path, { method: "PATCH", body }),
  del: <T = any>(path: string) => apiRequest<T>(path, { method: "DELETE" }),
  postForm: <T = any>(path: string, form: FormData) => apiRequest<T>(path, { method: "POST", form }),
  patchForm: <T = any>(path: string, form: FormData) => apiRequest<T>(path, { method: "PATCH", form }),
};

export const resolveUrl = (url: string): string => {
  if (!url) return url;
  if (url.startsWith("/api/")) return `${API_BASE}${url}`;
  return url;
};

/** Download a company file through the authorized backend stream (returns object URL). */
export async function downloadFileObjectUrl(fileId: string, preview = false): Promise<string> {
  const res = await apiRequest<Response>(`/api/files/${fileId}/download${preview ? "?preview=1" : ""}`, { raw: true, retryAuth: true });
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}
export async function triggerDownload(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
}
