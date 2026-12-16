import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import mongoose from "mongoose";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env.js";
import { openapiSpec } from "./docs/openapi.js";
import { asyncHandler, errorHandler, notFound, ok } from "./lib/errors.js";
import { PERMISSIONS as CATALOG } from "./lib/permissions.js";
import { authenticate, csrfGuard } from "./middleware/auth.js";
import { sanitize } from "./middleware/sanitize.js";
import { PermissionDoc } from "./models/Role.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { getSettings, adminRouter } from "./modules/admin/admin.routes.js";
import { authRouter } from "./modules/auth/auth.routes.js";
import { communicationRouter } from "./modules/communication/communication.routes.js";
import { dashboardRouter } from "./modules/dashboard/dashboard.routes.js";
import { filesRouter, foldersRouter, storageRouter } from "./modules/files/files.routes.js";
import { announcementsRouter, knowledgeRouter } from "./modules/knowledge/knowledge.routes.js";
import { calendarRouter, meetingsRouter } from "./modules/meetings/meetings.routes.js";
import { meetingIntegrationsRouter } from "./modules/meetings/integrations.routes.js";
import { notificationsRouter } from "./modules/notifications/notifications.routes.js";
import { organizationRouter } from "./modules/organization/organization.routes.js";
import { projectsRouter } from "./modules/projects/projects.routes.js";
import { reportsRouter } from "./modules/reports/reports.routes.js";
import { rolesRouter } from "./modules/roles/roles.routes.js";
import { searchRouter } from "./modules/search/search.routes.js";
import { tasksRouter } from "./modules/tasks/tasks.routes.js";
import { usersRouter } from "./modules/users/users.routes.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(cors({ origin: env.frontendOrigins, credentials: true }));
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());
  app.use(sanitize);
  app.use("/api/", rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: true, legacyHeaders: false }));
  app.use("/api", csrfGuard);

  app.get("/api/health", asyncHandler(async (_req: Request, res: Response) => {
    const dbOk = mongoose.connection.readyState === 1;
    ok(res, { status: dbOk ? "ok" : "degraded", db: dbOk ? "connected" : "disconnected", uptime: process.uptime(), time: new Date().toISOString() });
  }));

  app.get("/api/settings/public", asyncHandler(async (_req, res) => {
    const s = await getSettings().catch(() => null);
    ok(res, { companyName: s?.companyName ?? "Company Workspace", logoUrl: s?.logoUrl ?? "", googleEnabled: !!env.googleClientId && (s?.allowGoogleLogin ?? true) });
  }));

  app.get("/api/permissions", authenticate, asyncHandler(async (_req, res) => {
    const docs = await PermissionDoc.find().lean();
    ok(res, docs.length ? docs.map((d) => ({ code: d.code, label: d.label, group: d.group })) : CATALOG);
  }));

  app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openapiSpec));
  app.get("/api/openapi.json", (_req, res) => res.json(openapiSpec));

  app.use("/api/auth", authRouter);
  app.use("/api/employees", usersRouter);
  app.use("/api/roles", rolesRouter);
  // Mounted BEFORE organizationRouter (whose router.use(authenticate) would otherwise
  // intercept the public OAuth callbacks at /api/calendar/google|zoom/callback).
  app.use("/api/calendar", meetingIntegrationsRouter);
  app.use("/api", organizationRouter);
  app.use("/api/projects", projectsRouter);
  app.use("/api/tasks", tasksRouter);
  app.use("/api", communicationRouter);
  app.use("/api/files", filesRouter);
  app.use("/api/folders", foldersRouter);
  app.use("/api/storage", storageRouter);
  app.use("/api/meetings", meetingsRouter);
  app.use("/api/calendar", calendarRouter);
  app.use("/api/notifications", notificationsRouter);
  app.use("/api/knowledge", knowledgeRouter);
  app.use("/api/announcements", announcementsRouter);
  app.use("/api/dashboard", dashboardRouter);
  app.use("/api/search", searchRouter);
  app.use("/api/reports", reportsRouter);
  app.use("/api/admin", adminRouter);

  // Production single-service mode: the Docker image copies the built SPA into
  // ./public and SERVE_FRONTEND=true. Same-origin serving means no CORS or
  // VITE_API_URL juggling on PaaS hosts (Render/Fly). Disabled automatically
  // in dev when no public/index.html exists.
  const publicDir = process.env.PUBLIC_DIR ?? join(process.cwd(), "public");
  const indexHtml = join(publicDir, "index.html");
  if (process.env.SERVE_FRONTEND !== "false" && existsSync(indexHtml)) {
    app.use(express.static(publicDir));
    app.get("*", (req: Request, res: Response, next) => {
      if (req.path.startsWith("/api") || req.path.startsWith("/socket.io")) return next(notFound("Route not found"));
      res.sendFile(indexHtml);
    });
  }

  app.use("/api", (_req, _res, next) => next(notFound("Route not found")));
  app.use(errorHandler);
  return app;
}
