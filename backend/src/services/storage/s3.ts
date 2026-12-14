import { createHash } from "node:crypto";
import { DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../../config/env.js";
import type { StorageProvider, StorageUsage, StoredObject } from "./storage.js";

/** S3-compatible provider — works with AWS S3 and Cloudflare R2 (set S3_ENDPOINT). */
export class S3StorageProvider implements StorageProvider {
  readonly name = "s3";
  private client: S3Client;
  private bucket: string;
  constructor() {
    if (!env.s3.bucket) throw new Error("S3_BUCKET is required when STORAGE_PROVIDER=s3");
    this.bucket = env.s3.bucket;
    this.client = new S3Client({
      region: env.s3.region || "auto",
      endpoint: env.s3.endpoint || undefined,
      forcePathStyle: !!env.s3.endpoint,
      credentials: env.s3.accessKeyId ? { accessKeyId: env.s3.accessKeyId, secretAccessKey: env.s3.secretAccessKey } : undefined,
    });
  }
  async put(key: string, data: Buffer, mimeType: string): Promise<StoredObject> {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: data, ContentType: mimeType || "application/octet-stream" }));
    return { key, size: data.length, checksum: createHash("sha256").update(data).digest("hex"), mimeType };
  }
  async get(key: string): Promise<Buffer> {
    const out = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await out.Body!.transformToByteArray());
  }
  async delete(key: string): Promise<void> { await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key })); }
  async exists(key: string): Promise<boolean> {
    try { await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key })); return true; } catch { return false; }
  }
  async signedUrl(key: string, expiresSeconds = 300): Promise<string | null> {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: expiresSeconds });
  }
  async usage(): Promise<StorageUsage> {
    // Object-listing usage is computed from DB metadata in the files module;
    // here we only report provider availability (R2/S3 have no cheap total API).
    const h = await this.health();
    return { usedBytes: null, quotaBytes: null, provider: this.name, available: h.ok, error: h.message };
  }
  async health() {
    try { await this.client.send(new HeadBucketCommand({ Bucket: this.bucket })); return { ok: true }; }
    catch (e) { return { ok: false, message: e instanceof Error ? e.message : String(e) }; }
  }
}
