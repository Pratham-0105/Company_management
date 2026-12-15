import { createHash, randomBytes } from "node:crypto";
import { env } from "../../config/env.js";
import type { StorageProvider, StorageUsage, StoredObject } from "./storage.js";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

/**
 * Google Drive provider (Drive API v3, OAuth2 refresh-token auth).
 * Use a DEDICATED COMPANY Google account (e.g. your company Gmail), never an
 * employee's personal account — files then belong to the company account, not
 * to whoever uploaded them. Generate the refresh token once with:
 *   npm run google-drive-auth   (see scripts/google-drive-auth.ts)
 *
 * Objects are stored in one app folder ("Company Workspace" in My Drive, or
 * GOOGLE_DRIVE_FOLDER_ID). App folders/permissions remain metadata in MongoDB;
 * Drive is only the byte store, exactly like the other providers.
 * Retention: files older than GOOGLE_DRIVE_RETENTION_DAYS (default 60) are
 * auto-deleted by the sweep in files.service (app-wide, Drive objects removed).
 */
export class GoogleDriveStorageProvider implements StorageProvider {
  readonly name = "google-drive";
  private accessToken = "";
  private tokenExpiry = 0;
  private folderIdCache: string | null = null;
  private pathCache = new Map<string, string>();

  private assertConfigured() {
    const missing = [
      !env.googleDrive.clientId && "GOOGLE_DRIVE_CLIENT_ID",
      !env.googleDrive.clientSecret && "GOOGLE_DRIVE_CLIENT_SECRET",
      !env.googleDrive.refreshToken && "GOOGLE_DRIVE_REFRESH_TOKEN (run: npm run google-drive-auth)",
    ].filter(Boolean);
    if (missing.length) throw new Error(`Google Drive storage is not configured — missing ${missing.join(", ")}`);
  }

  private async token(): Promise<string> {
    this.assertConfigured();
    if (this.accessToken && this.tokenExpiry > Date.now() + 60_000) return this.accessToken;
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.googleDrive.clientId,
        client_secret: env.googleDrive.clientSecret,
        refresh_token: env.googleDrive.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    if (!res.ok) throw new Error(`Google Drive token exchange failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    const json = (await res.json()) as { access_token: string; expires_in?: number };
    this.accessToken = json.access_token;
    this.tokenExpiry = Date.now() + (json.expires_in ?? 3600) * 1000;
    return this.accessToken;
  }

  private async api(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.token();
    return fetch(`${DRIVE_API}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
    });
  }

  private fileId(key: string): string {
    return key.startsWith("drive:") ? key.slice("drive:".length) : key;
  }

  private async ensureFolder(): Promise<string> {
    if (env.googleDrive.folderId) return env.googleDrive.folderId;
    if (this.folderIdCache) return this.folderIdCache;
    const q = encodeURIComponent("name = 'Company Workspace' and mimeType = 'application/vnd.google-apps.folder' and trashed = false");
    const search = await this.api(`/files?q=${q}&fields=files(id)&supportsAllDrives=true&spaces=drive`);
    if (search.ok) {
      const json = (await search.json()) as { files?: { id: string }[] };
      if (json.files?.[0]?.id) { this.folderIdCache = json.files[0].id; return this.folderIdCache; }
    }
    const create = await this.api("/files?fields=id", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Company Workspace", mimeType: "application/vnd.google-apps.folder" }),
    });
    if (!create.ok) throw new Error(`Google Drive folder create failed (${create.status}): ${(await create.text()).slice(0, 200)}`);
    const json = (await create.json()) as { id: string };
    this.folderIdCache = json.id;
    return json.id;
  }

  /** Find-or-create nested Drive folders under the app root (used for chats/<chat>/<sender>/… keys). */
  private async ensurePathFolders(segments: string[]): Promise<string> {
    let parent = await this.ensureFolder();
    const pathSoFar: string[] = [];
    for (const seg of segments) {
      pathSoFar.push(seg);
      const cacheKey = pathSoFar.join("/");
      const cached = this.pathCache.get(cacheKey);
      if (cached) { parent = cached; continue; }
      const escaped = seg.replace(/'/g, "\\'");
      const q = encodeURIComponent(`name = '${escaped}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false and '${parent}' in parents`);
      const search = await this.api(`/files?q=${q}&fields=files(id)&supportsAllDrives=true&spaces=drive`);
      if (search.ok) {
        const json = (await search.json()) as { files?: { id: string }[] };
        if (json.files?.[0]?.id) { this.pathCache.set(cacheKey, json.files[0].id); parent = json.files[0].id; continue; }
      }
      const create = await this.api("/files?fields=id", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: seg, mimeType: "application/vnd.google-apps.folder", parents: [parent] }),
      });
      if (!create.ok) throw new Error(`Google Drive folder create failed (${create.status}): ${(await create.text()).slice(0, 200)}`);
      const json = (await create.json()) as { id: string };
      this.pathCache.set(cacheKey, json.id);
      parent = json.id;
    }
    return parent;
  }

  async put(key: string, data: Buffer, mimeType: string): Promise<StoredObject> {
    // Chat uploads use hierarchical keys chats/<chat>/<sender>/<uuid>/<filename>:
    // mirror that structure as real Drive folders (skipping the uuid segment).
    // All other keys keep the flat app-folder layout.
    const segments = key.split("/").filter(Boolean);
    const isChatKey = segments[0] === "chats";
    const folderSegs = isChatKey
      ? segments.slice(1, -1).filter((s) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s))
      : [];
    const folderId = folderSegs.length ? await this.ensurePathFolders(folderSegs) : await this.ensureFolder();
    const name = key.split("/").pop()?.replace(/[/\\"]/g, "_") || "file";
    const boundary = `cw_${randomBytes(16).toString("hex")}`;
    const metadata = JSON.stringify({ name, parents: [folderId] });
    const head = Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${mimeType || "application/octet-stream"}\r\n\r\n`,
      "utf8",
    );
    const tail = Buffer.from(`\r\n--${boundary}--`, "utf8");
    const token = await this.token();
    const res = await fetch(`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": `multipart/related; boundary=${boundary}` },
      body: new Uint8Array(Buffer.concat([head, data, tail])),
    });
    if (!res.ok) throw new Error(`Google Drive upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    const json = (await res.json()) as { id: string };
    return { key: `drive:${json.id}`, size: data.length, checksum: createHash("sha256").update(data).digest("hex"), mimeType };
  }

  async get(key: string): Promise<Buffer> {
    const res = await this.api(`/files/${encodeURIComponent(this.fileId(key))}?alt=media&supportsAllDrives=true`);
    if (!res.ok) throw new Error(`Google Drive download failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  private async patchTrashed(key: string, trashed: boolean): Promise<void> {
    const res = await this.api(`/files/${encodeURIComponent(this.fileId(key))}?supportsAllDrives=true`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trashed }),
    });
    if (!res.ok && res.status !== 404) throw new Error(`Google Drive ${trashed ? "trash" : "restore"} failed (${res.status})`);
  }
  async trash(key: string): Promise<void> { return this.patchTrashed(key, true); }
  async restore(key: string): Promise<void> { return this.patchTrashed(key, false); }

  async delete(key: string): Promise<void> {
    const res = await this.api(`/files/${encodeURIComponent(this.fileId(key))}?supportsAllDrives=true`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new Error(`Google Drive delete failed (${res.status})`);
  }

  async exists(key: string): Promise<boolean> {
    try {
      const res = await this.api(`/files/${encodeURIComponent(this.fileId(key))}?fields=id&supportsAllDrives=true`);
      return res.ok;
    } catch { return false; }
  }

  async signedUrl(): Promise<string | null> { return null; } // backend streams after authorization

  async usage(): Promise<StorageUsage> {
    try {
      const res = await this.api("/about?fields=storageQuota");
      if (!res.ok) return { usedBytes: null, quotaBytes: null, provider: this.name, available: false, error: `Drive about failed (${res.status})` };
      const json = (await res.json()) as { storageQuota?: { usage?: string; usageInDrive?: string; limit?: string } };
      const used = parseInt(json.storageQuota?.usageInDrive ?? json.storageQuota?.usage ?? "0", 10);
      const limit = parseInt(json.storageQuota?.limit ?? "0", 10);
      return { usedBytes: Number.isFinite(used) ? used : null, quotaBytes: limit > 0 ? limit : null, provider: this.name, available: true };
    } catch (e) {
      return { usedBytes: null, quotaBytes: null, provider: this.name, available: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async health(): Promise<{ ok: boolean; message?: string }> {
    try {
      const res = await this.api("/about?fields=user");
      return res.ok ? { ok: true } : { ok: false, message: `Drive about responded ${res.status}` };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }
}
