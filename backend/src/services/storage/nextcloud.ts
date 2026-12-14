import { createHash } from "node:crypto";
import { env } from "../../config/env.js";
import type { StorageProvider, StorageUsage, StoredObject } from "./storage.js";

/**
 * Nextcloud WebDAV adapter. Configure NEXTCLOUD_BASE_URL like
 * https://cloud.example.com/remote.php/dav/files/<username>/workspace
 * with an App Password. Files are streamed through the backend after authz,
 * so signedUrl() returns null.
 */
export class NextcloudStorageProvider implements StorageProvider {
  readonly name = "nextcloud";
  private base: string;
  private auth: string;
  constructor() {
    if (!env.nextcloud.baseUrl) throw new Error("NEXTCLOUD_BASE_URL is required when STORAGE_PROVIDER=nextcloud");
    this.base = env.nextcloud.baseUrl.replace(/\/$/, "");
    this.auth = "Basic " + Buffer.from(`${env.nextcloud.username}:${env.nextcloud.appPassword}`).toString("base64");
  }
  private url(key: string) { return `${this.base}/${key.split("/").map(encodeURIComponent).join("/")}`; }
  private async ensureParents(key: string) {
    const parts = key.split("/").slice(0, -1);
    let cur = this.base;
    for (const p of parts) {
      cur += "/" + encodeURIComponent(p);
      await fetch(cur, { method: "MKCOL", headers: { Authorization: this.auth } }).catch(() => undefined);
    }
  }
  async put(key: string, data: Buffer, mimeType: string): Promise<StoredObject> {
    await this.ensureParents(key);
    const res = await fetch(this.url(key), { method: "PUT", headers: { Authorization: this.auth, "Content-Type": mimeType || "application/octet-stream" }, body: new Uint8Array(data) });
    if (!res.ok && res.status !== 201 && res.status !== 204) throw new Error(`Nextcloud PUT failed (${res.status})`);
    return { key, size: data.length, checksum: createHash("sha256").update(data).digest("hex"), mimeType };
  }
  async get(key: string): Promise<Buffer> {
    const res = await fetch(this.url(key), { headers: { Authorization: this.auth } });
    if (!res.ok) throw new Error(`Nextcloud GET failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }
  async delete(key: string): Promise<void> {
    await fetch(this.url(key), { method: "DELETE", headers: { Authorization: this.auth } }).catch(() => undefined);
  }
  async exists(key: string): Promise<boolean> {
    const res = await fetch(this.url(key), { method: "HEAD", headers: { Authorization: this.auth } }).catch(() => null);
    return !!res?.ok;
  }
  async signedUrl(): Promise<string | null> { return null; }
  async usage(): Promise<StorageUsage> {
    const h = await this.health();
    return { usedBytes: null, quotaBytes: null, provider: this.name, available: h.ok, error: h.message };
  }
  async health() {
    try {
      const res = await fetch(`${this.base}/`, { method: "PROPFIND", headers: { Authorization: this.auth, Depth: "0" } });
      return res.ok || res.status === 207 ? { ok: true } : { ok: false, message: `Nextcloud responded ${res.status}` };
    } catch (e) { return { ok: false, message: e instanceof Error ? e.message : String(e) }; }
  }
}
