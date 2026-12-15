import "../config/env.js";
import { GoogleDriveStorageProvider } from "../services/storage/google-drive.js";

/**
 * Verify Google Drive storage end-to-end: health, usage, upload, download, delete.
 * Usage: npm run test-drive
 * Requires GOOGLE_DRIVE_CLIENT_ID/SECRET/REFRESH_TOKEN in backend/.env (npm run google-drive-auth).
 */
async function main() {
  const drive = new GoogleDriveStorageProvider();
  console.log("[test-drive] health check…");
  const health = await drive.health();
  console.log(`[test-drive] health: ${health.ok ? "OK" : `FAILED (${health.message ?? "unknown"})`}`);
  if (!health.ok) process.exit(1);
  const usage = await drive.usage();
  console.log(`[test-drive] usage: used=${usage.usedBytes} bytes quota=${usage.quotaBytes ?? "unlimited"} available=${usage.available}${usage.error ? ` (${usage.error})` : ""}`);
  const content = Buffer.from(`Company Workspace Drive test ${new Date().toISOString()}`);
  const put = await drive.put(`files/test-${Date.now()}/drive-test.txt`, content, "text/plain");
  console.log(`[test-drive] uploaded -> ${put.key} (${put.size} bytes)`);
  const got = await drive.get(put.key);
  const ok = got.equals(content);
  console.log(`[test-drive] downloaded back matches: ${ok}`);
  await drive.delete(put.key);
  const gone = !(await drive.exists(put.key));
  console.log(`[test-drive] deleted, gone: ${gone}`);
  if (!ok || !gone) process.exit(2);
  console.log("[test-drive] PASS — Google Drive storage works");
}
main().catch((e) => { console.error("[test-drive] failed:", e instanceof Error ? e.message : e); process.exit(1); });
