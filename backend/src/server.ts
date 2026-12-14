import { createServer } from "node:http";
import { assertSecrets, env } from "./config/env.js";
import { connectDb, disconnectDb } from "./config/database.js";
import { createApp } from "./app.js";
import { initSockets } from "./sockets/index.js";

async function main() {
  assertSecrets();
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try { await connectDb(); break; }
    catch (e) { lastErr = e; console.error(`[db] connection attempt ${attempt} failed, retrying…`); await new Promise((r) => setTimeout(r, 2000)); }
  }
  if (!process.env.MONGODB_URI && lastErr) console.error(lastErr);
  const app = createApp();
  const server = createServer(app);
  initSockets(server);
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
