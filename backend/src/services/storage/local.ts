import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { env } from "../../config/env.js";
import type { StorageProvider, StorageUsage, StoredObject } from "./storage.js";

export class LocalStorageProvider implements StorageProvider {
  readonly name = "local";
  private root: string;
  constructor(root = env.storageLocalPath) {
    this.root = resolve(process.cwd(), root);
  }
  private pathFor(key: string) {
    const p = resolve(this.root, key);
    if (p !== this.root && !p.startsWith(this.root + sep)) throw new Error("Path traversal blocked");
    return p;
  }
  async put(key: string, data: Buffer): Promise<StoredObject> {
    const p = this.pathFor(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
    return { key, size: data.length, checksum: createHash("sha256").update(data).digest("hex"), mimeType: "" };
  }
  async get(key: string): Promise<Buffer> { return readFile(this.pathFor(key)); }
  async delete(key: string): Promise<void> { await rm(this.pathFor(key), { force: true }); }
  async exists(key: string): Promise<boolean> { try { await stat(this.pathFor(key)); return true; } catch { return false; } }
  async signedUrl(): Promise<string | null> { return null; } // backend streams after authorization
  async usage(): Promise<StorageUsage> {
    try {
      let total = 0;
      const walk = async (dir: string): Promise<void> => {
        let entries; try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          const p = join(dir, e.name);
          if (e.isDirectory()) await walk(p); else if (e.isFile()) total += (await stat(p)).size;
        }
      };
      await walk(this.root);
      return { usedBytes: total, quotaBytes: null, provider: this.name, available: true };
    } catch (e) {
      return { usedBytes: null, quotaBytes: null, provider: this.name, available: false, error: String(e) };
    }
  }
  async health() { try { await mkdir(this.root, { recursive: true }); return { ok: true }; } catch (e) { return { ok: false, message: String(e) }; } }
}
