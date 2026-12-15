export interface StoredObject { key: string; size: number; checksum: string; mimeType: string }
export interface StorageUsage { usedBytes: number | null; quotaBytes: number | null; provider: string; available: boolean; error?: string }

export const BLOCKED_EXTENSIONS = [".exe", ".msi", ".bat", ".cmd", ".sh", ".ps1", ".php", ".jsp", ".asp", ".aspx", ".dll", ".com", ".scr", ".vbs", ".jar"];
export const blockedExtension = (name: string) => BLOCKED_EXTENSIONS.includes(name.slice(name.lastIndexOf(".")).toLowerCase());

/**
 * Company file bytes live behind this interface. The database stores metadata
 * + permissions only. Swap providers with STORAGE_PROVIDER env var — no
 * application code changes (see docs/ARCHITECTURE.md migration procedure).
 */
export interface StorageProvider {
  readonly name: string;
  put(key: string, data: Buffer, mimeType: string): Promise<StoredObject>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  /** Optional soft-delete sync (e.g. Google Drive trash): move object to provider trash without destroying bytes, so an app-level restore can bring it back. */
  trash?(key: string): Promise<void>;
  restore?(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Short-lived URL when the backend supports it (S3/R2); null = stream through backend after authz. */
  signedUrl(key: string, expiresSeconds?: number): Promise<string | null>;
  usage(): Promise<StorageUsage>;
  health(): Promise<{ ok: boolean; message?: string }>;
}
