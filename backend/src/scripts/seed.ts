import { connectDb, disconnectDb } from "../config/database.js";
import { env } from "../config/env.js";
import { bootstrapEnv, ensureBootstrap } from "../lib/bootstrap.js";
import { getStorage } from "../services/storage/index.js";

async function main() {
  const boot = bootstrapEnv();
  if (!boot) {
    console.error("SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (min 8 chars, not the placeholder) must be set in backend/.env — see .env.example");
    process.exit(1);
  }
  await connectDb();
  const result = await ensureBootstrap(boot);
  const health = await getStorage().health();
  console.log(`[seed] Super Admin ${result.created ? "created" : "already existed, role/status ensured"}: ${result.adminEmail}`);
  console.log(`[seed] storage provider '${env.storageProvider}' healthy: ${health.ok}`);
  console.log("[seed] done. Log in with SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD.");
  await disconnectDb();
}
main().catch(async (e) => { console.error(e); await disconnectDb().catch(() => undefined); process.exit(1); });
