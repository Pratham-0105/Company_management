import { env } from "../../config/env.js";
import { GoogleDriveStorageProvider } from "./google-drive.js";
import { LocalStorageProvider } from "./local.js";
import { NextcloudStorageProvider } from "./nextcloud.js";
import { S3StorageProvider } from "./s3.js";
import type { StorageProvider } from "./storage.js";

let cached: StorageProvider | null = null;
export function getStorage(): StorageProvider {
  if (cached) return cached;
  switch (env.storageProvider) {
    case "s3": case "r2": cached = new S3StorageProvider(); break;
    case "google-drive": case "gdrive": cached = new GoogleDriveStorageProvider(); break;
    case "nextcloud": cached = new NextcloudStorageProvider(); break;
    case "local": default: cached = new LocalStorageProvider(); break;
  }
  return cached;
}
export const storageProviderName = () => env.storageProvider === "r2" ? "s3" : env.storageProvider;
