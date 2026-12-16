import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import mongoose from "mongoose";
import request from "supertest";
import { io as ioClient, type Socket } from "socket.io-client";
import { createApp } from "../src/app.js";
import { connectDb, disconnectDb } from "../src/config/database.js";
import { hashPassword } from "../src/lib/auth.js";
import { SYSTEM_ROLES, PERMISSIONS } from "../src/lib/permissions.js";
import { Role, PermissionDoc } from "../src/models/Role.js";
import { Department } from "../src/models/Organization.js";
import { User, EmployeeProfile } from "../src/models/User.js";
import { CompanySettings, Notification } from "../src/models/System.js";
import { LocalStorageProvider } from "../src/services/storage/local.js";
import { initSockets } from "../src/sockets/index.js";
import { ensureBootstrap } from "../src/lib/bootstrap.js";
import { env } from "../src/config/env.js";
import { sendMail } from "../src/lib/mail.js";
import { GoogleDriveStorageProvider } from "../src/services/storage/google-drive.js";
import { FileRecord } from "../src/models/Storage.js";
import { runDriveRetentionSweep } from "../src/modules/files/files.service.js";
import { runMeetingReminders } from "../src/modules/meetings/meetings.service.js";
import { createProviderMeeting } from "../src/services/meetingProviders.js";

const TEST_URI = process.env.TEST_MONGODB_URI ?? "mongodb://localhost:27017/company-workspace-test";
const PW = "TestPass123!";
const app = createApp();

let superAgent: any, adminAgent: any, headAgent: any, engAgent: any, salesAgent: any, guestAgent: any;
let S: Record<string, any> = {};
let httpServer: Server;
let port = 0;

async function login(email: string) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/login").set("x-csrf-protection", "1").send({ email, password: PW });
  assert.equal(res.status, 200, `login ${email}: ${JSON.stringify(res.body)}`);
  return { agent, accessToken: res.body.data.accessToken as string, user: res.body.data.user };
}
const CSRF = { "x-csrf-protection": "1" };

async function makeUser(email: string, roleCode: string, opts: { department?: string; designation?: string; manager?: string; name?: string; status?: string } = {}) {
  const role = await Role.findOne({ code: roleCode }).lean();
  const user = await User.create({ email, passwordHash: await hashPassword(PW), role: role!._id, status: opts.status ?? "active" });
  await EmployeeProfile.create({
    user: user._id, fullName: opts.name ?? email.split("@")[0], employeeCode: `EMP-${email.split("@")[0].toUpperCase()}`,
    department: opts.department ?? undefined, designation: opts.designation ?? "Tester", manager: opts.manager ?? undefined, joiningDate: new Date(),
  });
  return user;
}

before(async () => {
  // Never send real email (or call real Zoom/Google/Drive APIs) from tests, even if backend/.env has live credentials.
  (env.smtp as any).host = "";
  (env as any).brevoApiKey = "";
  (env.zoom as any).accountId = ""; (env.zoom as any).clientId = ""; (env.zoom as any).clientSecret = "";
  (env.googleCalendar as any).serviceAccountEmail = ""; (env.googleCalendar as any).privateKey = "";
  (env.googleCalendar as any).refreshToken = ""; (env.googleCalendar as any).clientId = ""; (env.googleCalendar as any).clientSecret = "";
  (env.googleDrive as any).clientId = ""; (env.googleDrive as any).clientSecret = ""; (env.googleDrive as any).refreshToken = "";
  await connectDb(TEST_URI);
  await mongoose.connection.dropDatabase();
  for (const p of PERMISSIONS) await PermissionDoc.updateOne({ code: p.code }, { $set: { label: p.label, group: p.group } }, { upsert: true });
  const roleByCode = new Map<string, string>();
  for (const r of SYSTEM_ROLES) {
    const doc = await Role.findOneAndUpdate({ code: r.code }, { $set: { ...r, isSystem: true, updatedAt: new Date() } }, { upsert: true, new: true });
    roleByCode.set(r.code, String(doc._id));
  }
  S.roles = Object.fromEntries(roleByCode);
  const eng = await Department.create({ name: "Engineering", code: "engineering" });
  const sales = await Department.create({ name: "Sales", code: "sales" });
  S.engDept = String(eng._id); S.salesDept = String(sales._id);
  await CompanySettings.create({ key: "company", companyName: "Test Co", uploadMaxMb: 25 });

  const superUser = await makeUser("super@test.local", "super_admin", { name: "Super Admin" });
  const adminUser = await makeUser("admin@test.local", "admin", { name: "Admin User" });
  const headUser = await makeUser("head@test.local", "department_head", { department: S.engDept, name: "Eng Head", designation: "Engineering Manager" });
  await Department.updateOne({ _id: eng._id }, { head: headUser._id });
  const engUser = await makeUser("eng@test.local", "employee", { department: S.engDept, name: "Eng Employee", designation: "Flutter Developer", manager: String(headUser._id) });
  const salesUser = await makeUser("sales@test.local", "employee", { department: S.salesDept, name: "Sales Employee", designation: "Sales Executive" });
  const guestUser = await makeUser("guest@test.local", "guest", { name: "Guest User" });
  S.users = { super: String(superUser._id), admin: String(adminUser._id), head: String(headUser._id), eng: String(engUser._id), sales: String(salesUser._id), guest: String(guestUser._id) };

  superAgent = (await login("super@test.local")).agent;
  adminAgent = (await login("admin@test.local")).agent;
  headAgent = (await login("head@test.local")).agent;
  engAgent = (await login("eng@test.local")).agent;
  salesAgent = (await login("sales@test.local")).agent;
  guestAgent = (await login("guest@test.local")).agent;
  S.engToken = (await login("eng@test.local")).accessToken;
  S.headToken = (await login("head@test.local")).accessToken;

  httpServer = createServer(app);
  initSockets(httpServer);
  await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
  port = (httpServer.address() as any).port;
});

after(async () => {
  (httpServer as any)?.closeAllConnections?.();
  httpServer?.close();
  await mongoose.connection.dropDatabase().catch(() => undefined);
  await disconnectDb();
});

test("unit: local storage provider put/get/delete, checksum, traversal blocked, unavailable root reported", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cw-storage-"));
  try {
    const storage = new LocalStorageProvider(dir);
    const health = await storage.health();
    assert.equal(health.ok, true);
    const put = await storage.put("files/a/hello.txt", Buffer.from("hello"), "text/plain");
    assert.equal(put.size, 5);
    assert.ok(put.checksum.length >= 32);
    assert.equal((await storage.get("files/a/hello.txt")).toString(), "hello");
    assert.equal(await storage.exists("files/a/hello.txt"), true);
    await assert.rejects(() => storage.get("../../etc/passwd"), /traversal/i);
    await storage.delete("files/a/hello.txt");
    assert.equal(await storage.exists("files/a/hello.txt"), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("bootstrap (AUTO_SEED path) is idempotent and creates a loginable Super Admin", async () => {
  const rolesBefore = await Role.countDocuments({ isSystem: true });
  const first = await ensureBootstrap({ adminEmail: "boot@test.local", adminPassword: PW, adminName: "Boot Admin" });
  assert.equal(first.created, true);
  const second = await ensureBootstrap({ adminEmail: "boot@test.local", adminPassword: "DifferentPass999!", adminName: "Boot Admin" });
  assert.equal(second.created, false);
  assert.equal(await Role.countDocuments({ isSystem: true }), rolesBefore);
  assert.equal(await User.countDocuments({ email: "boot@test.local" }), 1);
  // Original password still works (re-running bootstrap must not reset it)
  const login = await request(app).post("/api/auth/login").set(CSRF).send({ email: "boot@test.local", password: PW });
  assert.equal(login.status, 200);
});

test("brevo api provider: sendMail posts to api.brevo.com with api-key header (mocked fetch, no network)", async () => {
  const origFetch = globalThis.fetch;
  const origKey = env.brevoApiKey;
  const origFrom = env.smtp.from;
  let captured: any = null;
  (globalThis as any).fetch = async (url: string, init: any) => {
    captured = { url: String(url), init };
    return new Response(JSON.stringify({ messageId: "test-123" }), { status: 201, headers: { "content-type": "application/json" } });
  };
  try {
    (env as any).brevoApiKey = "xkeysib-testkey";
    env.smtp.from = "Company Workspace <swamverseinfotek@gmail.com>";
    const r = await sendMail({ to: "emp@example.com", subject: "You're invited", text: "hello", html: "<p>hello</p>" });
    assert.equal(r.sent, true);
    assert.equal(captured.url, "https://api.brevo.com/v3/smtp/email");
    // (drive upload URL asserted in the google-drive provider test below)
    assert.equal(captured.init.method, "POST");
    assert.equal(captured.init.headers["api-key"], "xkeysib-testkey");
    const body = JSON.parse(captured.init.body);
    assert.equal(body.sender.email, "swamverseinfotek@gmail.com");
    assert.equal(body.sender.name, "Company Workspace");
    assert.deepEqual(body.to, [{ email: "emp@example.com" }]);
    assert.equal(body.subject, "You're invited");
    assert.equal(body.textContent, "hello");
  } finally {
    globalThis.fetch = origFetch;
    (env as any).brevoApiKey = origKey;
    env.smtp.from = origFrom;
  }
});

test("google meet provider: refresh-token OAuth + Calendar create returns real hangout link (mocked fetch)", async () => {
  const origFetch = globalThis.fetch;
  const savedCal = { ...env.googleCalendar };
  const savedDrive = { clientId: env.googleDrive.clientId, clientSecret: env.googleDrive.clientSecret };
  let eventBody: any = null;
  (globalThis as any).fetch = async (url: string, init: any = {}) => {
    const u = String(url);
    if (u.includes("oauth2.googleapis.com/token")) {
      assert.ok(String(init.body).includes("refresh_token"), "oauth refresh_token grant used");
      return new Response(JSON.stringify({ access_token: "gtok" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/calendars/primary/events")) {
      eventBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ id: "evt-1", hangoutLink: "https://meet.google.com/abc-defg-hij" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("unexpected url " + u, { status: 500 });
  };
  try {
    (env.googleCalendar as any).refreshToken = "rtok";
    (env.googleDrive as any).clientId = "cid";
    (env.googleDrive as any).clientSecret = "csecret";
    const r = await createProviderMeeting("google-meet", {
      title: "Demo", startAt: new Date(), endAt: new Date(Date.now() + 1800_000), timezone: "Asia/Kolkata",
      attendeeEmails: ["a@example.com"],
    });
    assert.equal(r.link, "https://meet.google.com/abc-defg-hij");
    assert.equal(r.placeholder, false);
    assert.equal(r.providerMeetingId, "evt-1");
    assert.equal(eventBody.conferenceData.createRequest.conferenceSolutionKey.type, "hangoutsMeet");
    assert.deepEqual(eventBody.attendees, [{ email: "a@example.com" }]);
  } finally {
    globalThis.fetch = origFetch;
    Object.assign(env.googleCalendar, savedCal);
    (env.googleDrive as any).clientId = savedDrive.clientId;
    (env.googleDrive as any).clientSecret = savedDrive.clientSecret;
  }
});

test("zoom provider with organizer token: creates real join_url via mocked Zoom API", async () => {
  const origFetch = globalThis.fetch;
  let authHeader = "";
  (globalThis as any).fetch = async (url: string, init: any = {}) => {
    authHeader = String(init.headers?.authorization ?? "");
    return new Response(JSON.stringify({ id: 987654321, join_url: "https://zoom.us/j/987654321" }), { status: 201, headers: { "content-type": "application/json" } });
  };
  try {
    const r = await createProviderMeeting("zoom", { title: "Demo", startAt: new Date(), endAt: new Date(Date.now() + 1800_000) }, "user-zoom-token");
    assert.equal(r.link, "https://zoom.us/j/987654321");
    assert.equal(r.placeholder, false);
    assert.equal(authHeader, "Bearer user-zoom-token");
  } finally { globalThis.fetch = origFetch; }
});

test("google drive provider: token+folder+multipart upload, get, exists, delete, usage (mocked fetch)", async () => {
  const origFetch = globalThis.fetch;
  const saved = { ...env.googleDrive };
  let uploadBody = "";
  let uploadUrl = "";
  let deletedPath = "";
  const patchBodies: string[] = [];
  const searchUrls: string[] = [];
  (globalThis as any).fetch = async (url: string, init: any = {}) => {
    const u = String(url);
    if (u.includes("oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({ access_token: "tok-1", expires_in: 3600 }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/upload/drive/v3/files")) {
      uploadUrl = u;
      uploadBody = Buffer.from(init.body).toString("utf8");
      return new Response(JSON.stringify({ id: "file123" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/drive/v3/files") && u.includes("q=")) {
      searchUrls.push(u);
      return new Response(JSON.stringify({ files: [{ id: "folder-1" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/drive/v3/about")) {
      return new Response(JSON.stringify({ storageUse: "12345", storageQuota: { limit: "15000000000", usage: "12345" } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/drive/v3/files/") && (init.method ?? "GET") === "PATCH") {
      patchBodies.push(String(init.body ?? ""));
      return new Response(JSON.stringify({ id: "file123", trashed: String(init.body ?? "").includes("true") }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/drive/v3/files/") && (init.method ?? "GET") === "DELETE") {
      deletedPath = u;
      return new Response(null, { status: 204 });
    }
    if (u.includes("alt=media")) return new Response(Buffer.from("hello-drive"), { status: 200 });
    if (u.includes("/drive/v3/files/")) {
      return new Response(JSON.stringify({ id: "file123" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("unexpected url " + u, { status: 500 });
  };
  try {
    (env.googleDrive as any).clientId = "cid";
    (env.googleDrive as any).clientSecret = "csecret";
    (env.googleDrive as any).refreshToken = "rtok";
    (env.googleDrive as any).folderId = "";
    const drive = new GoogleDriveStorageProvider();
    const put = await drive.put("files/uuid-123/report.pdf", Buffer.from("PDFDATA"), "application/pdf");
    assert.equal(put.key, "drive:file123");
    assert.equal(put.size, 7);
    assert.ok(uploadUrl.startsWith("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart"), `correct upload endpoint, got ${uploadUrl}`);
    assert.ok(uploadBody.includes("report.pdf"), "multipart body includes filename");
    assert.ok(uploadBody.includes("folder-1"), "multipart metadata parents the app folder");
    assert.equal((await drive.get("drive:file123")).toString(), "hello-drive");
    assert.equal(await drive.exists("drive:file123"), true);
    await drive.trash!("drive:file123");
    await drive.restore!("drive:file123");
    assert.deepEqual(patchBodies, ['{"trashed":true}', '{"trashed":false}']);
    await drive.delete("drive:file123");
    assert.ok(deletedPath.includes("file123"));
    const usage = await drive.usage();
    assert.equal(usage.usedBytes, 12345);
    assert.equal(usage.quotaBytes, 15000000000);
    assert.equal(usage.available, true);
    assert.equal((await drive.health()).ok, true);
    // Chat keys mirror into nested Drive folders: chats/<chat>/<sender>/<uuid>/<name>
    const chatPut = await drive.put("chats/Jay&Viru/Jay/11111111-2222-3333-4444-555555555555/note.txt", Buffer.from("hi"), "text/plain");
    assert.equal(chatPut.key, "drive:file123");
    assert.ok(searchUrls.some((s) => s.includes("Jay%26Viru")), `chat folder search expected, got ${JSON.stringify(searchUrls)}`);
    assert.ok(searchUrls.some((s) => s.includes("'Jay'")), "sender folder search expected");
    assert.ok(uploadBody.includes("note.txt"));
  } finally {
    globalThis.fetch = origFetch;
    Object.assign(env.googleDrive, saved);
  }
});

test("google drive retention sweep deletes drive files older than the window, keeps recent ones", async () => {
  const old = await FileRecord.create({
    name: "old-drive.txt", originalName: "old-drive.txt", mimeType: "text/plain", size: 5,
    storageProvider: "google-drive", storageKey: "drive:old-1", uploadedBy: S.users.admin, visibility: "company",
  });
  await FileRecord.updateOne({ _id: old._id }, { $set: { createdAt: new Date(Date.now() - 61 * 86400_000) } });
  const fresh = await FileRecord.create({
    name: "fresh-drive.txt", originalName: "fresh-drive.txt", mimeType: "text/plain", size: 5,
    storageProvider: "google-drive", storageKey: "drive:fresh-1", uploadedBy: S.users.admin, visibility: "company",
  });
  const result = await runDriveRetentionSweep(60);
  assert.ok(result.deleted >= 1);
  const oldAfter = await FileRecord.findById(old._id).lean();
  assert.ok(oldAfter?.deletedAt, "old drive file soft-deleted by sweep");
  assert.ok(oldAfter?.purgedAt, "old drive file bytes purged");
  const freshAfter = await FileRecord.findById(fresh._id).lean();
  assert.equal(freshAfter?.deletedAt ?? null, null, "fresh drive file untouched");
  await FileRecord.deleteOne({ _id: fresh._id });
  await FileRecord.deleteOne({ _id: old._id });
});

test("critical scenarios (sequential)", async (t) => {
  await t.test("auth: wrong password rejected, correct login works, /me returns permissions", async () => {
    const bad = await request(app).post("/api/auth/login").set(CSRF).send({ email: "eng@test.local", password: "wrong-password" });
    assert.equal(bad.status, 401);
    const me = await engAgent.get("/api/auth/me");
    assert.equal(me.status, 200);
    assert.ok(me.body.data.user.permissions.includes("files.view"));
    // Desktop clients (x-client: desktop) get refresh tokens in-body and can refresh without cookies.
    const deskLogin = await request(app).post("/api/auth/login").set(CSRF).set("x-client", "desktop").send({ email: "eng@test.local", password: PW });
    assert.equal(deskLogin.status, 200);
    assert.ok(deskLogin.body.data.refreshToken, "desktop login returns refreshToken");
    assert.equal(deskLogin.body.data.user.email, "eng@test.local");
    await new Promise((r) => setTimeout(r, 1100)); // JWT iat is second-granular; wait so rotated token differs
    const refreshed = await request(app).post("/api/auth/refresh").set(CSRF).set("x-client", "desktop").send({ refreshToken: deskLogin.body.data.refreshToken });
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.ok(refreshed.body.data.accessToken);
    assert.ok(refreshed.body.data.refreshToken);
    assert.notEqual(refreshed.body.data.refreshToken, deskLogin.body.data.refreshToken);
    // Old (rotated-out) refresh token is rejected on reuse; Bearer refresh also works.
    assert.equal((await request(app).post("/api/auth/refresh").set(CSRF).send({ refreshToken: deskLogin.body.data.refreshToken })).status, 401);
    const bearerRefreshed = await request(app).post("/api/auth/refresh").set(CSRF).set("Authorization", `Bearer ${refreshed.body.data.refreshToken}`).send({});
    assert.equal(bearerRefreshed.status, 200);
    const unauth = await request(app).get("/api/auth/me");
    assert.equal(unauth.status, 401);
  });

  await t.test("Scenario B: privilege escalation is blocked (self-promote, admin creating super admin, employee creating roles/employees)", async () => {
    // Employee tries to promote themselves
    const selfPromote = await engAgent.patch(`/api/employees/${S.users.eng}`).set(CSRF).send({ roleId: S.roles.admin });
    assert.ok([400, 403, 422].includes(selfPromote.status), `expected blocked, got ${selfPromote.status}`);
    // Admin (non-super) cannot create a Super Admin
    const createSuper = await adminAgent.post("/api/employees").set(CSRF).send({
      email: "evil@test.local", password: "EvilPass123!", fullName: "Evil", roleId: S.roles.super_admin,
    });
    assert.equal(createSuper.status, 403);
    // Employee cannot create roles or employees
    const role = await engAgent.post("/api/roles").set(CSRF).send({ name: "Hacked", code: "hacked", privilegeLevel: 99, permissions: ["users.view"] });
    assert.equal(role.status, 403);
    const emp = await engAgent.post("/api/employees").set(CSRF).send({ email: "x@test.local", fullName: "X", password: "Xpass12345!", roleId: S.roles.employee });
    assert.equal(emp.status, 403);
    // Admin cannot assign the admin role itself (equal privilege)
    const assignAdmin = await adminAgent.post("/api/employees").set(CSRF).send({
      email: "peer@test.local", password: "PeerPass123!", fullName: "Peer", roleId: S.roles.admin,
    });
    assert.equal(assignAdmin.status, 403);
  });

  await t.test("Scenario A: department-private and private files are invisible to other departments; owner + super admin can access", async () => {
    // Sales-department file uploaded by super admin
    const up = await superAgent.post("/api/files/upload").set(CSRF)
      .attach("file", Buffer.from("sales-secret"), "sales-plan.txt")
      .field("visibility", "department").field("departmentId", S.salesDept);
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const salesFileId = up.body.data.file.id;
    S.salesFileId = salesFileId;
    // Engineering employee cannot view or download, and it does not appear in search
    assert.equal((await engAgent.get(`/api/files/${salesFileId}`)).status, 403);
    assert.equal((await engAgent.get(`/api/files/${salesFileId}/download`)).status, 403);
    const search = await engAgent.get("/api/search?q=sales-plan");
    assert.ok(!(search.body.data.files ?? []).some((f: any) => f.id === salesFileId));
    // Sales employee + super admin can
    assert.equal((await salesAgent.get(`/api/files/${salesFileId}`)).status, 200);
    const dl = await salesAgent.get(`/api/files/${salesFileId}/download`);
    assert.equal(dl.status, 200);
    assert.equal(dl.text, "sales-secret");
    // Private file from engineering employee is invisible to sales
    const priv = await engAgent.post("/api/files/upload").set(CSRF)
      .attach("file", Buffer.from("my-private-notes"), "eng-private.txt").field("visibility", "private");
    assert.equal(priv.status, 201);
    assert.equal((await salesAgent.get(`/api/files/${priv.body.data.file.id}`)).status, 403);
    // Guest cannot see company files by default
    const comp = await superAgent.post("/api/files/upload").set(CSRF)
      .attach("file", Buffer.from("company-wide"), "handbook.txt").field("visibility", "company");
    assert.equal(comp.status, 201);
    assert.equal((await guestAgent.get(`/api/files/${comp.body.data.file.id}`)).status, 403);
    assert.equal((await engAgent.get(`/api/files/${comp.body.data.file.id}`)).status, 200);
  });

  await t.test("Scenario F: private project invisible to non-members, visible to members", async () => {
    const proj = await superAgent.post("/api/projects").set(CSRF).send({
      name: "Secret Project", visibility: "private", department: S.engDept, members: [{ userId: S.users.eng, role: "member" }],
    });
    assert.equal(proj.status, 201, JSON.stringify(proj.body));
    S.projectId = proj.body.data.project.id;
    assert.equal((await salesAgent.get(`/api/projects/${S.projectId}`)).status, 403);
    const list = await salesAgent.get("/api/projects?limit=100");
    assert.ok(!(list.body.data.items ?? []).some((p: any) => p.id === S.projectId));
    assert.equal((await engAgent.get(`/api/projects/${S.projectId}`)).status, 200);
    assert.equal((await guestAgent.get(`/api/projects/${S.projectId}`)).status, 403);
  });

  await t.test("tasks: create/assign, assignee updates status,(employee cannot do full edit), comments + activity, kanban-visible scope", async () => {
    const task = await headAgent.post("/api/tasks").set(CSRF).send({
      title: "Build onboarding screen", assigneeIds: [S.users.eng], project: S.projectId, priority: "high",
      dueDate: new Date(Date.now() + 86400_000).toISOString(),
    });
    assert.equal(task.status, 201, JSON.stringify(task.body));
    S.taskId = task.body.data.task.id;
    // sales cannot see it (project is private; not assignee)
    assert.equal((await salesAgent.get(`/api/tasks/${S.taskId}`)).status, 403);
    // assignee can update status
    const upd = await engAgent.patch(`/api/tasks/${S.taskId}`).set(CSRF).send({ status: "in_progress" });
    assert.equal(upd.status, 200, JSON.stringify(upd.body));
    assert.equal(upd.body.data.task.status, "in_progress");
    // employee without tasks.update cannot retitle (full edit)
    const full = await engAgent.patch(`/api/tasks/${S.taskId}`).set(CSRF).send({ title: "Renamed by employee" });
    assert.equal(full.status, 403);
    // comment + activity
    const comment = await engAgent.post(`/api/tasks/${S.taskId}/comments`).set(CSRF).send({ body: "Started on this" });
    assert.equal(comment.status, 201);
    const act = await engAgent.get(`/api/tasks/${S.taskId}/activity`);
    assert.ok((act.body.data ?? []).some((a: any) => a.action === "status_changed"));
    // my-tasks scope
    const mine = await engAgent.get("/api/tasks?scope=my");
    assert.ok((mine.body.data.items ?? []).some((x: any) => x.id === S.taskId));
  });

  await t.test("Scenario E: private DM inaccessible to non-member (REST + search + socket room join)", async () => {
    const dm = await engAgent.post("/api/conversations").set(CSRF).send({ type: "dm", userId: S.users.head });
    assert.equal(dm.status, 201, JSON.stringify(dm.body));
    S.dmId = dm.body.data.conversation.id;
    const msg = await engAgent.post(`/api/conversations/${S.dmId}/messages`).set(CSRF).send({ body: "confidential-banana-42" });
    assert.equal(msg.status, 201, JSON.stringify(msg.body));
    // sales is not a member
    assert.equal((await salesAgent.get(`/api/conversations/${S.dmId}/messages`)).status, 403);
    const search = await salesAgent.get("/api/search?q=confidential-banana");
    assert.equal((search.body.data.messages ?? []).length, 0);
    // head (member) can read
    assert.equal((await headAgent.get(`/api/conversations/${S.dmId}/messages`)).status, 200);
    // Fetching marks delivered (WhatsApp-style receipts): eng now sees head in deliveredTo.
    const engView = await engAgent.get(`/api/conversations/${S.dmId}/messages`);
    const deliveredMsg = (engView.body.data.items ?? []).find((x: any) => x.body.includes("confidential-banana"));
    assert.ok(deliveredMsg, "confidential message in eng view");
    assert.ok((deliveredMsg.deliveredTo ?? []).includes(S.users.head), `expected deliveredTo to include head, got ${JSON.stringify(deliveredMsg.deliveredTo)}`);
    // Socket.IO: non-member refused room join; member can send and other member receives
    const mk = (token: string) => ioClient(`http://127.0.0.1:${port}`, { auth: { token }, transports: ["websocket"], reconnection: false });
    const salesSock: Socket = mk((await login("sales@test.local")).accessToken);
    await new Promise<void>((resolve, reject) => { salesSock.on("connect", resolve); salesSock.on("connect_error", reject); setTimeout(() => reject(new Error("timeout")), 5000); });
    const joinRes: any = await new Promise((resolve) => salesSock.emit("conversation:join", S.dmId, resolve));
    assert.equal(joinRes?.error, "forbidden");
    salesSock.disconnect();

    const engSock: Socket = mk(S.engToken);
    const headSock: Socket = mk(S.headToken);
    await Promise.all([
      new Promise<void>((r) => engSock.on("connect", () => r())),
      new Promise<void>((r) => headSock.on("connect", () => r())),
    ]);
    const engJoin: any = await new Promise((resolve) => engSock.emit("conversation:join", S.dmId, resolve));
    assert.equal(engJoin?.ok, true);
    const headJoin: any = await new Promise((resolve) => headSock.emit("conversation:join", S.dmId, resolve));
    assert.equal(headJoin?.ok, true);
    try {
      const received = new Promise<any>((resolve) => headSock.once("message:new", resolve));
      const ack: any = await new Promise((resolve) => engSock.emit("message:send", { conversationId: S.dmId, body: "via-socket-hello" }, resolve));
      assert.equal(ack?.ok, true, JSON.stringify(ack));
      const got = await Promise.race([received, new Promise((_, rej) => setTimeout(() => rej(new Error("no socket delivery")), 5000))]);
      assert.equal(got.body, "via-socket-hello");
    } finally { engSock.disconnect(); headSock.disconnect(); }
  });

  await t.test("chat attachments: private doc attached in DM is auto-shared to the participant only", async () => {
    const up = await engAgent.post("/api/files/upload").set(CSRF).attach("file", Buffer.from("chat-doc-content"), "chat-doc.txt").field("visibility", "private");
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const fid = up.body.data.file.id;
    // Before sharing: head has no access to eng's private file
    assert.equal((await headAgent.get(`/api/files/${fid}/download`)).status, 403);
    const msg = await engAgent.post(`/api/conversations/${S.dmId}/messages`).set(CSRF).send({ body: "doc attached", attachmentIds: [fid] });
    assert.equal(msg.status, 201, JSON.stringify(msg.body));
    // After attaching in the DM, head (participant) can download; sales (non-participant) still cannot
    const dl = await headAgent.get(`/api/files/${fid}/download`);
    assert.equal(dl.status, 200);
    assert.equal(dl.text, "chat-doc-content");
    assert.equal((await salesAgent.get(`/api/files/${fid}/download`)).status, 403);
  });

  await t.test("chat direct upload: documents land in chats/<participants>/<sender>/ structure, non-member blocked", async () => {
    const up = await engAgent.post(`/api/conversations/${S.dmId}/attachments/upload`).set(CSRF)
      .attach("file", Buffer.from("direct-chat-doc"), "direct.txt");
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const fid = up.body.data.file.id;
    const rec = await FileRecord.findById(fid).lean();
    // Participants are "Eng Employee" & "Eng Head" (duplicate first names -> full names), sender segment = eng's full name.
    assert.ok(String(rec?.storageKey).startsWith("chats/Eng Employee&Eng Head/Eng Employee/"), `unexpected storageKey ${rec?.storageKey}`);
    assert.equal(rec?.visibility, "private");
    // Non-member cannot upload into this DM
    const blocked = await salesAgent.post(`/api/conversations/${S.dmId}/attachments/upload`).set(CSRF)
      .attach("file", Buffer.from("nope"), "nope.txt");
    assert.equal(blocked.status, 403);
    // Sending it in chat shares it with the participant (head can download, sales cannot)
    const msg = await engAgent.post(`/api/conversations/${S.dmId}/messages`).set(CSRF).send({ body: "direct doc", attachmentIds: [fid] });
    assert.equal(msg.status, 201);
    assert.equal((await headAgent.get(`/api/files/${fid}/download`)).status, 200);
    assert.equal((await salesAgent.get(`/api/files/${fid}/download`)).status, 403);
  });

  await t.test("channels: private channel hidden from non-members", async () => {
    const ch = await superAgent.post("/api/channels").set(CSRF).send({ name: "eng-only", type: "private", memberIds: [S.users.eng] });
    assert.equal(ch.status, 201, JSON.stringify(ch.body));
    const chId = ch.body.data.channel.id;
    assert.equal((await salesAgent.get(`/api/channels/${chId}/messages`)).status, 403);
    assert.equal((await engAgent.post(`/api/channels/${chId}/messages`).set(CSRF).send({ body: "channel-secret-7" })).status, 201);
    const search = await salesAgent.get("/api/search?q=channel-secret");
    assert.equal((search.body.data.messages ?? []).length, 0);
  });

  await t.test("files: versions preserved + restore, trash/restore/purge, executable blocked, unauthenticated download denied (Scenario G local mode)", async () => {
    const pdfUp = await engAgent.post("/api/files/upload").set(CSRF)
      .attach("file", Buffer.from("%PDF-1.4 obj /Type /Page obj /Type /Page obj /Type /Pages %%EOF"), "two.pdf").field("visibility", "company");
    assert.equal(pdfUp.status, 201);
    assert.equal(pdfUp.body.data.file.pdfPages, 2);
    const up = await engAgent.post("/api/files/upload").set(CSRF).attach("file", Buffer.from("version-one"), "doc.txt").field("visibility", "company");
    assert.equal(up.status, 201);
    const fid = up.body.data.file.id;
    const v2 = await engAgent.post(`/api/files/${fid}/versions`).set(CSRF).attach("file", Buffer.from("version-two"), "doc.txt");
    assert.equal(v2.status, 201, JSON.stringify(v2.body));
    assert.equal(v2.body.data.version, 2);
    let dl = await engAgent.get(`/api/files/${fid}/download`);
    assert.equal(dl.text, "version-two");
    const restore = await engAgent.post(`/api/files/${fid}/versions/1/restore`).set(CSRF).send({});
    assert.equal(restore.status, 200);
    dl = await engAgent.get(`/api/files/${fid}/download`);
    assert.equal(dl.text, "version-one");
    // download-url: local provider streams through the backend (no permanent public URL)
    const du = await engAgent.get(`/api/files/${fid}/download-url`);
    assert.equal(du.status, 200);
    assert.ok(du.body.data.mode === "stream" || (du.body.data.mode === "signed" && du.body.data.expiresInSeconds > 0));
    // unauthenticated download
    assert.equal((await request(app).get(`/api/files/${fid}/download`)).status, 401);
    // executable blocked
    const exe = await engAgent.post("/api/files/upload").set(CSRF).attach("file", Buffer.from("MZ"), "evil.exe");
    assert.ok([400, 422].includes(exe.status), `exe status ${exe.status}`);
    // trash + restore
    assert.equal((await engAgent.delete(`/api/files/${fid}`).set(CSRF)).status, 200);
    assert.equal((await engAgent.get(`/api/files/${fid}/download`)).status, 404);
    assert.equal((await engAgent.post(`/api/files/${fid}/restore`).set(CSRF).send({})).status, 200);
    assert.equal((await engAgent.get(`/api/files/${fid}/download`)).status, 200);
    // sales cannot trash eng's company file
    assert.equal((await salesAgent.delete(`/api/files/${fid}`).set(CSRF)).status, 403);
    S.versionedFileId = fid;
  });

  await t.test("sharing: view-only share grants preview but not download-restricted private file; revoke works", async () => {
    const up = await engAgent.post("/api/files/upload").set(CSRF).attach("file", Buffer.from("shared-secret-doc"), "shared-doc.txt").field("visibility", "private");
    assert.equal(up.status, 201);
    const fid = up.body.data.file.id;
    assert.equal((await salesAgent.get(`/api/files/${fid}`)).status, 403);
    const share = await engAgent.post(`/api/files/${fid}/share`).set(CSRF).send({ granteeType: "user", granteeId: S.users.sales, access: "view" });
    assert.equal(share.status, 201, JSON.stringify(share.body));
    assert.equal((await salesAgent.get(`/api/files/${fid}`)).status, 200);
    // view-only: preview allowed, download denied (sales retains files.download role perm, but share is view-only and file is private)
    assert.equal((await salesAgent.get(`/api/files/${fid}/download?preview=1`)).status, 200);
    assert.equal((await salesAgent.get(`/api/files/${fid}/download`)).status, 403);
    const shareId = share.body.data.share.id;
    assert.equal((await engAgent.delete(`/api/files/${fid}/shares/${shareId}`).set(CSRF)).status, 200);
    assert.equal((await salesAgent.get(`/api/files/${fid}`)).status, 403);
  });

  await t.test("invitation flow: invite -> accept -> login; password reset flow (dev token)", async () => {
    const inv = await superAgent.post("/api/employees/invitations").set(CSRF).send({
      email: "invited@test.local", fullName: "Invited Person", roleId: S.roles.employee, departmentId: S.engDept,
    });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    // No SMTP_* in the test env: email is a safe no-op, admin gets the link instead.
    assert.equal(inv.body.data.emailed, false);
    const token = inv.body.data.inviteToken;
    const pub = request.agent(app);
    const accept = await pub.post("/api/auth/accept-invite").set(CSRF).send({ token, password: "InvitedPass123!", fullName: "Invited Person" });
    assert.equal(accept.status, 200, JSON.stringify(accept.body));
    const me = await pub.get("/api/auth/me");
    assert.equal(me.status, 200);
    // password reset
    const forgot = await request(app).post("/api/auth/forgot-password").set(CSRF).send({ email: "invited@test.local" });
    assert.equal(forgot.status, 200);
    const devToken = forgot.body.data.devResetToken;
    assert.ok(devToken, "dev reset token returned in non-production");
    const reset = await request(app).post("/api/auth/reset-password").set(CSRF).send({ token: devToken, password: "NewPass12345!" });
    assert.equal(reset.status, 200);
    const oldLogin = await request(app).post("/api/auth/login").set(CSRF).send({ email: "invited@test.local", password: "InvitedPass123!" });
    assert.equal(oldLogin.status, 401);
    const newLogin = await request(app).post("/api/auth/login").set(CSRF).send({ email: "invited@test.local", password: "NewPass12345!" });
    assert.equal(newLogin.status, 200);
  });

  await t.test("Scenario C+D: deactivated employee loses access immediately; company file + reassigned task survive", async () => {
    // Throwaway employee created by super admin
    const created = await superAgent.post("/api/employees").set(CSRF).send({
      email: "temp@test.local", password: PW, fullName: "Temp Employee", roleId: S.roles.employee, departmentId: S.engDept,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const tempId = created.body.data.user.id;
    // Password-created accounts must confirm email before first login.
    assert.equal(created.body.data.user.status, "invited");
    const tempLoginEarly = await request(app).post("/api/auth/login").set(CSRF).send({ email: "temp@test.local", password: PW });
    assert.equal(tempLoginEarly.status, 403);
    const verifyToken = new URL(created.body.data.verificationUrl).searchParams.get("token");
    assert.ok(verifyToken);
    const verified = await request(app).post("/api/auth/verify-email").set(CSRF).send({ token: verifyToken });
    assert.equal(verified.status, 200);
    const tempAgent = (await login("temp@test.local")).agent;
    const up = await tempAgent.post("/api/files/upload").set(CSRF).attach("file", Buffer.from("temp-company-file"), "temp-file.txt").field("visibility", "company");
    assert.equal(up.status, 201);
    const tempFileId = up.body.data.file.id;
    const task = await superAgent.post("/api/tasks").set(CSRF).send({ title: "Temp task to reassign", assigneeIds: [tempId] });
    assert.equal(task.status, 201);
    const tempTaskId = task.body.data.task.id;
    assert.equal((await tempAgent.get("/api/auth/me")).status, 200);
    // Deactivate with reassignment to eng employee
    const deact = await superAgent.patch(`/api/employees/${tempId}/status`).set(CSRF).send({ status: "deactivated", reassignTo: S.users.eng });
    assert.equal(deact.status, 200, JSON.stringify(deact.body));
    assert.ok(deact.body.data.reassignedTasks >= 1);
    // Temp's existing session is revoked / account inactive
    const after = await tempAgent.get("/api/auth/me");
    assert.ok([401, 403].includes(after.status), `expected blocked, got ${after.status}`);
    // Fresh login also blocked
    const relogin = await request(app).post("/api/auth/login").set(CSRF).send({ email: "temp@test.local", password: PW });
    assert.ok([401, 403].includes(relogin.status));
    // Company file remains accessible to admins (Scenario D)
    assert.equal((await superAgent.get(`/api/files/${tempFileId}`)).status, 200);
    const dl = await adminAgent.get(`/api/files/${tempFileId}/download`);
    assert.equal(dl.status, 200);
    assert.equal(dl.text, "temp-company-file");
    // Task reassigned
    const taskNow = await superAgent.get(`/api/tasks/${tempTaskId}`);
    assert.ok((taskNow.body.data.task.assignees ?? []).some((a: any) => a.id === S.users.eng));
    // Audit log has the events
    const audit = await superAgent.get("/api/admin/audit-logs?action=file.uploaded&limit=5");
    assert.ok((audit.body.data.items ?? []).length >= 1);
  });

  await t.test("custom role with only tasks.view cannot create projects/tasks content actions", async () => {
    const role = await superAgent.post("/api/roles").set(CSRF).send({ name: "Viewer Only", code: "viewer_only", privilegeLevel: 15, permissions: ["tasks.view", "projects.view", "files.view"] });
    assert.equal(role.status, 201, JSON.stringify(role.body));
    const created = await superAgent.post("/api/employees").set(CSRF).send({
      email: "viewer@test.local", password: PW, fullName: "Viewer", roleId: role.body.data.role.id,
    });
    assert.equal(created.status, 201);
    const vToken = new URL(created.body.data.verificationUrl).searchParams.get("token");
    assert.equal((await request(app).post("/api/auth/verify-email").set(CSRF).send({ token: vToken })).status, 200);
    const viewer = (await login("viewer@test.local")).agent;
    assert.equal((await viewer.post("/api/tasks").set(CSRF).send({ title: "should fail" })).status, 403);
    assert.equal((await viewer.post("/api/projects").set(CSRF).send({ name: "should fail" })).status, 403);
    assert.equal((await viewer.get("/api/tasks?scope=my")).status, 200);
  });

  await t.test("email confirmation flow: create-with-password stays invited until verified (single-use), resend is generic", async () => {
    // Created by Admin (not Super Admin) so the Super Admin test-user notification fires.
    const created = await adminAgent.post("/api/employees").set(CSRF).send({
      email: "mailtest@test.local", password: PW, fullName: "Mail Test", roleId: S.roles.employee,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.user.status, "invited");
    assert.equal(created.body.data.emailed, false); // no SMTP in test env
    const token = new URL(created.body.data.verificationUrl).searchParams.get("token");
    assert.ok(token);
    // Cannot sign in before confirming
    const early = await request(app).post("/api/auth/login").set(CSRF).send({ email: "mailtest@test.local", password: PW });
    assert.equal(early.status, 403);
    // Wrong token rejected
    assert.equal((await request(app).post("/api/auth/verify-email").set(CSRF).send({ token: "invalid-token-value-1234" })).status, 400);
    // Resend endpoint responds generically (no enumeration)
    const resend = await request(app).post("/api/auth/resend-verification").set(CSRF).send({ email: "mailtest@test.local" });
    assert.equal(resend.status, 200);
    // Correct token activates + is single-use
    assert.equal((await request(app).post("/api/auth/verify-email").set(CSRF).send({ token })).status, 200);
    assert.equal((await request(app).post("/api/auth/verify-email").set(CSRF).send({ token })).status, 400);
    const login = await request(app).post("/api/auth/login").set(CSRF).send({ email: "mailtest@test.local", password: PW });
    assert.equal(login.status, 200);
    assert.ok(login.body.data.user.emailVerifiedAt);
    // Super Admin got notified to add this email as a Google test user (Testing mode has no API for it)
    const pendingNotif = await Notification.findOne({ user: S.users.super, type: "google_test_user_pending" }).lean();
    assert.ok(pendingNotif, "super admin notified about google test user pending");
    // Admin can mark the email as added via settings; it persists in googleTestUsersConfirmed
    const patched = await superAgent.patch("/api/admin/settings").set(CSRF).send({ companyName: "Test Co", googleTestUsersConfirmed: ["mailtest@test.local"] });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    const settingsRes = await superAgent.get("/api/admin/settings");
    assert.ok((settingsRes.body.data.settings.googleTestUsersConfirmed ?? []).includes("mailtest@test.local"));
  });

  await t.test("calendar meetings: schedule (zoom placeholder), visibility, RSVP, reschedule, reminder, overview, cancel", async () => {
    const start = new Date(Date.now() + 10 * 60_000).toISOString();
    const end = new Date(Date.now() + 70 * 60_000).toISOString();
    const created = await headAgent.post("/api/meetings").set(CSRF).send({
      title: "Sprint planning", startAt: start, endAt: end, timezone: "Asia/Kolkata",
      meetingType: "zoom", participantIds: [S.users.eng, S.users.sales],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const meeting = created.body.data.meeting;
    assert.ok(meeting.meetingLink.startsWith("https://zoom.us/j/"));
    assert.equal(meeting.linkIsPlaceholder, true); // no Zoom API creds in test env
    const mid = meeting.id;
    // Participants can view; outsider guest cannot
    assert.equal((await salesAgent.get(`/api/meetings/${mid}`)).status, 200);
    assert.equal((await guestAgent.get(`/api/meetings/${mid}`)).status, 403);
    // Guest cannot create meetings (no meetings.create permission)
    assert.equal((await guestAgent.post("/api/meetings").set(CSRF).send({ title: "x", startAt: start, endAt: end, meetingType: "zoom" })).status, 403);
    // RSVP
    const rsvp = await engAgent.post(`/api/meetings/${mid}/respond`).set(CSRF).send({ status: "accepted" });
    assert.equal(rsvp.status, 200);
    assert.equal(rsvp.body.data.meeting.participants.find((p: any) => p.user.id === S.users.eng)?.responseStatus, "accepted");
    // Non-organizer participant cannot edit
    assert.equal((await engAgent.patch(`/api/meetings/${mid}`).set(CSRF).send({ title: "Hijacked" })).status, 403);
    // Organizer reschedules to +15min from now (inside reminder window)
    const newStart = new Date(Date.now() + 15 * 60_000).toISOString();
    const newEnd = new Date(Date.now() + 75 * 60_000).toISOString();
    const patched = await headAgent.patch(`/api/meetings/${mid}`).set(CSRF).send({ title: "Sprint planning (moved)", startAt: newStart, endAt: newEnd });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(new Date(patched.body.data.meeting.startAt).getTime(), new Date(newStart).getTime());
    // Reminder sweep fires once for meetings starting within 30 minutes
    const first = await runMeetingReminders();
    assert.ok(first.reminded >= 1);
    const second = await runMeetingReminders();
    assert.equal(second.reminded, 0);
    // Calendar overview includes the meeting
    const from = new Date(Date.now() - 86400_000).toISOString();
    const to = new Date(Date.now() + 2 * 86400_000).toISOString();
    const overview = await headAgent.get(`/api/calendar/overview?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    assert.equal(overview.status, 200);
    assert.ok((overview.body.data.meetings ?? []).some((m: any) => m.id === mid));
    // Manual-link flow: organizer creates in Zoom themselves and pastes the join link back.
    const manual = await headAgent.post("/api/meetings").set(CSRF).send({
      title: "Manual Zoom", startAt: start, endAt: end, meetingType: "zoom",
      meetingLink: "https://zoom.us/j/12345678901", participantIds: [S.users.eng],
    });
    assert.equal(manual.status, 201, JSON.stringify(manual.body));
    assert.equal(manual.body.data.meeting.meetingLink, "https://zoom.us/j/12345678901");
    assert.equal(manual.body.data.meeting.linkIsPlaceholder, false);
    const badLink = await headAgent.post("/api/meetings").set(CSRF).send({
      title: "Bad link", startAt: start, endAt: end, meetingType: "zoom", meetingLink: "https://meet.google.com/abc-defg-hij",
    });
    assert.equal(badLink.status, 400);
    const relinked = await headAgent.patch(`/api/meetings/${manual.body.data.meeting.id}`).set(CSRF).send({ meetingLink: "https://zoom.us/j/10987654321?pwd=secret" });
    assert.equal(relinked.status, 200, JSON.stringify(relinked.body));
    assert.equal(relinked.body.data.meeting.meetingLink, "https://zoom.us/j/10987654321?pwd=secret");

    // Cancel by organizer; record remains visible to participants as cancelled
    assert.equal((await headAgent.delete(`/api/meetings/${mid}`).set(CSRF)).status, 200);
    const after = await salesAgent.get(`/api/meetings/${mid}`);
    assert.equal(after.body.data.meeting.status, "cancelled");
  });

  await t.test("per-user google connection: mocked OAuth callback stores connection; organizer creates real Meet link", async () => {
    const origFetch = globalThis.fetch;
    let calendarAuth = "";
    (globalThis as any).fetch = async (url: string, init: any = {}) => {
      const u = String(url);
      if (u.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "g-access", refresh_token: "g-refresh", expires_in: 3600, scope: "openid email https://www.googleapis.com/auth/calendar.events" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (u.includes("openidconnect.googleapis.com/v1/userinfo")) {
        return new Response(JSON.stringify({ email: "eng@example.com" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (u.includes("/calendars/primary/events")) {
        calendarAuth = String(init.headers?.authorization ?? "");
        return new Response(JSON.stringify({ id: "evt-9", hangoutLink: "https://meet.google.com/real-link-123" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("unexpected url " + u, { status: 500 });
    };
    try {
      const savedDriveId = (env.googleDrive as any).clientId;
      const savedDriveSecret = (env.googleDrive as any).clientSecret;
      (env.googleDrive as any).clientId = "cid-test";
      (env.googleDrive as any).clientSecret = "csecret-test";
      const connect = await engAgent.get("/api/calendar/google/connect-url");
      assert.equal(connect.status, 200, JSON.stringify(connect.body));
      const state = new URL(connect.body.data.url).searchParams.get("state");
      assert.ok(state);
      const cb = await request(app).get(`/api/calendar/google/callback?code=testcode&state=${state}`);
      assert.ok([200, 302].includes(cb.status), `callback status ${cb.status}`);
      const status = await engAgent.get("/api/calendar/integrations/status");
      assert.equal(status.body.data.google.connected, true);
      assert.equal(status.body.data.google.email, "eng@example.com");
      // Successful connection auto-marks the workspace email in the confirmed test-users checklist.
      const settingsDoc = await CompanySettings.findOne({ key: "company" }).lean();
      assert.ok((settingsDoc?.googleTestUsersConfirmed ?? []).includes("eng@test.local"));
      const created = await engAgent.post("/api/meetings").set(CSRF).send({
        title: "Eng meet", startAt: new Date(Date.now() + 3600_000).toISOString(), endAt: new Date(Date.now() + 7200_000).toISOString(),
        meetingType: "google-meet", participantIds: [S.users.sales],
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.data.meeting.meetingLink, "https://meet.google.com/real-link-123");
      assert.equal(created.body.data.meeting.linkIsPlaceholder, false);
      assert.equal(calendarAuth, "Bearer g-access");
      (env.googleDrive as any).clientId = savedDriveId;
      (env.googleDrive as any).clientSecret = savedDriveSecret;
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await t.test("dashboard + reports endpoints respond for admin; employee reports scoped", async () => {
    const dash = await superAgent.get("/api/dashboard/summary");
    assert.equal(dash.status, 200);
    assert.ok(dash.body.data.admin.totalEmployees >= 6);
    const rep = await superAgent.get("/api/reports/tasks");
    assert.equal(rep.status, 200);
    assert.ok(rep.body.data.total >= 1);
    // employee without reports.view is denied the endpoint
    assert.equal((await engAgent.get("/api/reports/tasks")).status, 403);
  });
});
