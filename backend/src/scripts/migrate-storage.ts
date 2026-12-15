import { randomUUID } from "node:crypto";
import { connectDb, disconnectDb } from "../config/database.js";
import { env } from "../config/env.js";
import { EmployeeProfile } from "../models/User.js";
import { FileRecord, FileVersion } from "../models/Storage.js";
import { getStorage } from "../services/storage/index.js";
import { LocalStorageProvider } from "../services/storage/local.js";
import { S3StorageProvider } from "../services/storage/s3.js";
import { NextcloudStorageProvider } from "../services/storage/nextcloud.js";
import { GoogleDriveStorageProvider } from "../services/storage/google-drive.js";
import type { StorageProvider } from "../services/storage/storage.js";

/**
 * Copy every stored object (current files, all versions, avatars) from the
 * currently configured provider (STORAGE_PROVIDER) to TARGET_STORAGE_PROVIDER,
 * updating storageProvider/storageKey in MongoDB per record as copies succeed.
 * File IDs, metadata and permissions are preserved.
 *
 * Usage:
 *   TARGET_STORAGE_PROVIDER=s3 npm run migrate-storage
 *   TARGET_STORAGE_PROVIDER=nextcloud npm run migrate-storage
 *
 * Take a mongodump first. Keep the source objects until you've verified
 * downloads on the target, then flip STORAGE_PROVIDER and restart.
 */
function targetProvider(): StorageProvider {
  const t = (process.env.TARGET_STORAGE_PROVIDER ?? "").toLowerCase();
  if (t === "google-drive" || t === "gdrive") return new GoogleDriveStorageProvider();
  if (t === "s3" || t === "r2") return new S3StorageProvider();
  if (t === "nextcloud") return new NextcloudStorageProvider();
  if (t === "local") return new LocalStorageProvider(process.env.TARGET_STORAGE_LOCAL_PATH ?? env.storageLocalPath);
  console.error("Set TARGET_STORAGE_PROVIDER=google-drive|s3|nextcloud|local (with that provider's env vars configured).");
  process.exit(1);
}

async function main() {
  const source = getStorage();
  const target = targetProvider();
  if (source.name === target.name && process.env.TARGET_STORAGE_LOCAL_PATH === undefined) {
    console.error(`Source and target are both '${source.name}'. Set TARGET_STORAGE_PROVIDER to a different provider (or TARGET_STORAGE_LOCAL_PATH for a local→local move).`);
    process.exit(1);
  }
  const srcHealth = await source.health();
  const dstHealth = await target.health();
  if (!srcHealth.ok || !dstHealth.ok) {
    console.error(`Health check failed — source ok=${srcHealth.ok} (${srcHealth.message ?? ""}), target ok=${dstHealth.ok} (${dstHealth.message ?? ""})`);
    process.exit(1);
  }
  await connectDb();
  console.log(`[migrate] ${source.name} → ${target.name}`);

  let copied = 0;
  let failures = 0;
  const copyObject = async (key: string): Promise<string> => {
    const data = await source.get(key);
    const ext = key.includes(".") ? key.slice(key.lastIndexOf(".")) : "";
    const newKey = `migrated/${randomUUID()}${ext}`;
    await target.put(newKey, data, "application/octet-stream");
    copied++;
    return newKey;
  };

  const versions = await FileVersion.find().lean();
  for (const v of versions) {
    try {
      const newKey = await copyObject(v.storageKey);
      await FileVersion.updateOne({ _id: v._id }, { storageProvider: target.name, storageKey: newKey });
      const file = await FileRecord.findById(v.file).lean();
      if (file && file.storageKey === v.storageKey) await FileRecord.updateOne({ _id: file._id }, { storageProvider: target.name, storageKey: newKey });
    } catch (e) {
      failures++;
      console.error(`[migrate] version ${String(v._id)} (${v.storageKey}) failed:`, e instanceof Error ? e.message : e);
    }
  }
  // Files whose current object has no version row (defensive; normally none)
  const files = await FileRecord.find().lean();
  for (const f of files) {
    if (f.storageProvider === target.name) continue;
    const hasVersion = versions.some((v) => String(v.file) === String(f._id) && v.storageKey === f.storageKey);
    if (hasVersion) continue;
    try {
      const newKey = await copyObject(f.storageKey);
      await FileRecord.updateOne({ _id: f._id }, { storageProvider: target.name, storageKey: newKey });
    } catch (e) {
      failures++;
      console.error(`[migrate] file ${String(f._id)} (${f.storageKey}) failed:`, e instanceof Error ? e.message : e);
    }
  }
  const avatars = await EmployeeProfile.find({ avatarStorageKey: { $ne: "" } }).lean();
  for (const p of avatars) {
    if (!p.avatarStorageKey) continue;
    try {
      const newKey = await copyObject(p.avatarStorageKey);
      await EmployeeProfile.updateOne({ _id: p._id }, { avatarStorageKey: newKey });
    } catch (e) {
      failures++;
      console.error(`[migrate] avatar for profile ${String(p._id)} failed:`, e instanceof Error ? e.message : e);
    }
  }
  console.log(`[migrate] done: ${copied} object(s) copied, ${failures} failure(s).`);
  console.log(`[migrate] next: verify downloads, then set STORAGE_PROVIDER=${target.name} in backend/.env and restart. Keep source objects until verified.`);
  await disconnectDb();
  if (failures > 0) process.exit(2);
}

main().catch(async (e) => { console.error(e); await disconnectDb().catch(() => undefined); process.exit(1); });
