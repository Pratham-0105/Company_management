import { createServer } from "node:http";
import { assertSecrets, env } from "./config/env.js";
import { connectDb, disconnectDb } from "./config/database.js";
import { createApp } from "./app.js";
import { initSockets } from "./sockets/index.js";
import { bootstrapEnv, ensureBootstrap } from "./lib/bootstrap.js";

async function main() {
  assertSecrets();
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try { await connectDb(); break; }
    catch (e) {
      lastErr = e;
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`[db] connection attempt ${attempt} failed: ${msg}`);
      console.error("[db] hint: verify MONGODB_URI is set (no quotes/spaces), the DB user password is correct, and Atlas Network Access allows 0.0.0.0/0");
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (lastErr) console.error("[db] all connection attempts failed; starting in degraded mode (health shows disconnected):", lastErr instanceof Error ? lastErr.message : lastErr);
  if (process.env.AUTO_SEED === "true") {
    const boot = bootstrapEnv();
    if (!boot) {
      console.warn("[bootstrap] AUTO_SEED=true but SEED_ADMIN_EMAIL/SEED_ADMIN_PASSWORD are missing or placeholder — skipping. Set them in the host's env vars.");
    } else {
      try {
        const r = await ensureBootstrap(boot);
        console.log(`[bootstrap] Super Admin ${r.created ? "created" : "already present"}: ${r.adminEmail}`);
      } catch (e) {
        console.error("[bootstrap] failed (server will still start; check DB connectivity and redeploy):", e);
      }
    }
  }
  const app = createApp();
  const server = createServer(app);
  initSockets(server);
  // Google Drive retention: auto-delete Drive-backed files past the retention
  // window (default 60 days, GOOGLE_DRIVE_RETENTION_DAYS=0 disables).
  // Meeting reminders: participants get email + in-app notification 30 min before start.
  {
    const { runMeetingReminders } = await import("./modules/meetings/meetings.service.js");
    const sweep = () => void runMeetingReminders().catch((e) => console.error("[meetings] reminder sweep failed:", e));
    setTimeout(sweep, 30_000).unref?.();
    setInterval(sweep, 15 * 60_000).unref?.();
  }
  if (env.storageProvider === "google-drive" && env.googleDrive.retentionDays > 0) {
    const { runDriveRetentionSweep } = await import("./modules/files/files.service.js");
    const sweep = () => void runDriveRetentionSweep().catch((e) => console.error("[retention] sweep failed:", e));
    setTimeout(sweep, 60_000).unref?.();
    setInterval(sweep, 24 * 3600_000).unref?.();
    console.log(`[retention] google-drive retention sweep enabled (${env.googleDrive.retentionDays}d)`);
  }
  server.listen(env.port, () => {
    console.log(`[server] listening on http://localhost:${env.port} (storage: ${env.storageProvider})`);
    console.log(`[server] API docs: http://localhost:${env.port}/api/docs`);
  });
  const shutdown = async (signal: string) => {
    console.log(`[server] ${signal} — shutting down`);
    server.close(async () => { await disconnectDb(); process.exit(0); });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}
main().catch((e) => { console.error(e); process.exit(1); });
