import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Minimal .env loader (avoids an extra dependency). Real env vars win.
const here = dirname(fileURLToPath(import.meta.url));
for (const candidate of [resolve(here, "../../../.env"), resolve(here, "../../.env"), resolve(process.cwd(), ".env"), resolve(process.cwd(), "../.env")]) {
  if (!existsSync(candidate)) continue;
  for (const line of readFileSync(candidate, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  break;
}

const num = (v: string | undefined, d: number) => (v ? Number(v) : d);

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  isProd: process.env.NODE_ENV === "production",
  port: num(process.env.PORT, 5000),
  frontendUrl: (process.env.FRONTEND_URL ?? "http://localhost:5173").split(",")[0].trim(),
  frontendOrigins: [...new Set([...(process.env.FRONTEND_URL ?? "http://localhost:5173").split(",").map((s) => s.trim()).filter(Boolean), "http://localhost:5173", "http://localhost:4173", "http://127.0.0.1:5173", "https://tauri.localhost", "tauri://localhost", "http://tauri.localhost"])],
  mongoUri: process.env.MONGODB_URI ?? "mongodb://localhost:27017/company-workspace",
  jwtAccessSecret: process.env.JWT_ACCESS_SECRET ?? "",
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET ?? "",
  accessTtlMin: num(process.env.ACCESS_TOKEN_TTL_MIN, 15),
  refreshTtlDays: num(process.env.REFRESH_TOKEN_TTL_DAYS, 7),
  bcryptRounds: num(process.env.BCRYPT_ROUNDS, 12),
  storageProvider: (process.env.STORAGE_PROVIDER ?? "local").toLowerCase(),
  storageLocalPath: process.env.STORAGE_LOCAL_PATH ?? "./storage-data",
  maxFileMb: num(process.env.MAX_FILE_MB, 25),
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? "",
  brevoApiKey: process.env.BREVO_API_KEY ?? "",
  smtp: {
    host: process.env.SMTP_HOST ?? "",
    port: num(process.env.SMTP_PORT, 587),
    user: process.env.SMTP_USER ?? "",
    pass: process.env.SMTP_PASS ?? "",
    from: process.env.SMTP_FROM ?? "no-reply@localhost",
  },
  s3: {
    bucket: process.env.S3_BUCKET ?? "",
    region: process.env.S3_REGION ?? "auto",
    endpoint: process.env.S3_ENDPOINT ?? "",
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
  },
  zoom: {
    accountId: process.env.ZOOM_ACCOUNT_ID ?? "",
    clientId: process.env.ZOOM_CLIENT_ID ?? "",
    clientSecret: process.env.ZOOM_CLIENT_SECRET ?? "",
  },
  googleCalendar: {
    serviceAccountEmail: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ?? "",
    privateKey: (process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY ?? "").replace(/\\n/g, "\n"),
    calendarId: process.env.GOOGLE_CALENDAR_ID ?? "primary",
    // OAuth user refresh-token path (same company account/client as Drive by default — scopes: calendar.events).
    clientId: process.env.GOOGLE_CALENDAR_CLIENT_ID ?? "",
    clientSecret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET ?? "",
    refreshToken: process.env.GOOGLE_CALENDAR_REFRESH_TOKEN ?? "",
  },
  googleOauthPublishingStatus: (process.env.GOOGLE_OAUTH_PUBLISHING_STATUS ?? "testing").toLowerCase(),
  googleDrive: {
    clientId: process.env.GOOGLE_DRIVE_CLIENT_ID ?? "",
    clientSecret: process.env.GOOGLE_DRIVE_CLIENT_SECRET ?? "",
    refreshToken: process.env.GOOGLE_DRIVE_REFRESH_TOKEN ?? "",
    folderId: process.env.GOOGLE_DRIVE_FOLDER_ID ?? "",
    retentionDays: num(process.env.GOOGLE_DRIVE_RETENTION_DAYS, 60), // 0 = never auto-delete
  },
  nextcloud: {
    baseUrl: process.env.NEXTCLOUD_BASE_URL ?? "",
    username: process.env.NEXTCLOUD_USERNAME ?? "",
    appPassword: process.env.NEXTCLOUD_APP_PASSWORD ?? "",
  },
};

export function assertSecrets() {
  if (env.isProd) {
    for (const [name, val] of [["JWT_ACCESS_SECRET", env.jwtAccessSecret], ["JWT_REFRESH_SECRET", env.jwtRefreshSecret]] as const) {
      if (!val || val.includes("change-me")) throw new Error(`${name} must be set to a strong secret in production`);
    }
  } else if (!env.jwtAccessSecret || !env.jwtRefreshSecret) {
    console.warn("[warn] JWT secrets not set — using development defaults. Set them in .env.");
  }
}
export const accessSecret = () => env.jwtAccessSecret || "dev-only-access-secret-change-me";
export const refreshSecret = () => env.jwtRefreshSecret || "dev-only-refresh-secret-change-me";
