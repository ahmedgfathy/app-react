// Express server for the chat archive. All data comes from Prisma Postgres.
import express from "express";
import { existsSync, statSync } from "node:fs";
import { join, extname, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { PrismaClient } from "@prisma/client";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const MEDIA_DIR = join(ROOT, "storage");
const DIST_DIR = join(ROOT, "dist");
const PORT = Number(process.env.APP_PORT || 3001);

// Load .env before the Prisma client reads DATABASE_URL.
try {
  process.loadEnvFile(join(ROOT, ".env"));
} catch {
  /* .env is optional when the host sets the variable */
}

const SUB_DAYS = 30;
const SUB_PRICE = "100";
const INSTAPAY = "ahmedgfathy@instapay";
const ADMIN_MOBILE = process.env.ADMIN_MOBILE || "01002778090";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "ZeroCall20!@H";
const SESSION_DAYS = 30;

const prisma = new PrismaClient();

/* ---------- small helpers ---------- */

function int(value, fallback, min, max) {
  const n = parseInt(value ?? "", 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

const nowIso = () => new Date().toISOString();

// Accept Arabic-Indic digits, spaces, dashes and a 20 country code.
function normalizeMobile(value) {
  const map = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9", "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9" };
  let s = String(value ?? "").replace(/[٠-٩۰-۹]/g, (d) => map[d] || d).replace(/[^\d]/g, "");
  if (s.startsWith("0020")) s = s.slice(4);
  else if (s.startsWith("20") && s.length === 12) s = s.slice(2);
  return s;
}

const MOBILE_RE = /^01[0125]\d{8}$/;

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function checkPassword(password, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const test = scryptSync(String(password), salt, 64);
  const ref = Buffer.from(hash, "hex");
  return test.length === ref.length && timingSafeEqual(test, ref);
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function newPassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  let out = "";
  for (const byte of randomBytes(10)) out += chars[byte % chars.length];
  return out;
}

function daysLeft(subEnd) {
  if (!subEnd) return null;
  const ms = Date.parse(subEnd) - Date.now();
  return Math.max(0, Math.ceil(ms / 86400000));
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    mobile: row.mobile,
    role: row.role,
    status: row.status,
    createdAt: row.createdAt,
    activatedAt: row.activatedAt,
    subStart: row.subStart,
    subEnd: row.subEnd,
    deletedAt: row.deletedAt,
    daysLeft: daysLeft(row.subEnd),
  };
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ---------- seed the super admin ---------- */

async function seedAdmin() {
  const mobile = normalizeMobile(ADMIN_MOBILE);
  const exists = await prisma.user.findUnique({ where: { mobile } });
  if (!exists) {
    await prisma.user.create({
      data: {
        name: "Super Admin",
        mobile,
        password: hashPassword(ADMIN_PASSWORD),
        role: "super_admin",
        status: "active",
        createdAt: nowIso(),
        activatedAt: nowIso(),
      },
    });
    console.log("Super admin created:", mobile);
  } else if (exists.role !== "super_admin") {
    await prisma.user.update({ where: { id: exists.id }, data: { role: "super_admin", status: "active" } });
  }
}

/* ---------- sessions ---------- */

async function startSession(res, userId) {
  const token = randomBytes(24).toString("hex");
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  await prisma.session.create({ data: { token, userId, createdAt: nowIso(), expiresAt: expires } });
  res.setHeader("set-cookie", `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`);
}

async function endSession(req, res) {
  const token = parseCookies(req.headers.cookie).sid;
  if (token) await prisma.session.deleteMany({ where: { token } });
  res.setHeader("set-cookie", "sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
}

async function currentUser(req) {
  const token = parseCookies(req.headers.cookie).sid;
  if (!token) return null;
  const session = await prisma.session.findUnique({ where: { token }, include: { user: true } });
  if (!session) return null;
  if (Date.parse(session.expiresAt) < Date.now()) {
    await prisma.session.deleteMany({ where: { token } });
    return null;
  }
  const user = session.user;
  if (user.status === "deleted") return null;
  if (user.role !== "super_admin" && user.status !== "active") return null;
  return user;
}

const requireUser = wrap(async (req, res, next) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: "يجب تسجيل الدخول.", code: "auth" });
  req.user = user;
  next();
});

const requireAdmin = wrap(async (req, res, next) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: "يجب تسجيل الدخول.", code: "auth" });
  if (user.role !== "super_admin") return res.status(403).json({ error: "هذه الصفحة للإدارة فقط.", code: "forbidden" });
  req.user = user;
  next();
});

/* ---------- app ---------- */

const app = express();
app.use(express.json({ limit: "64kb" }));

// WhatsApp client (local only — Vercel serverless can't hold persistent connections)
let waClient = null;
let waQrCode = null;

try {
  const { Client, LocalAuth } = require("whatsapp-web.js");
  waClient = new Client({
    authStrategy: new LocalAuth({ clientId: "call-archive" }),
    puppeteer: {
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"]
    }
  });
  waClient.on("qr", (qr) => {
    waQrCode = qr;
    console.log("WhatsApp QR ready — scan with WhatsApp Business");
  });
  waClient.on("ready", () => {
    console.log("WhatsApp client connected!");
  });
  waClient.on("disconnected", (reason) => {
    console.log("WhatsApp disconnected:", reason);
    waQrCode = null;
  });
  waClient.initialize();
} catch (e) {
  console.error("WhatsApp client init failed:", e);
}

app.get("/api/admin/whatsapp/qr", requireAdmin, wrap(async (req, res) => {
  res.json({ ok: !!waQrCode, qr: waQrCode || null });
}));

app.get("/api/admin/whatsapp/status", requireAdmin, wrap(async (req, res) => {
  res.json({ ok: true, scanning: false, groups: [], selected: [] });
}));

app.post("/api/auth/register", wrap(async (req, res) => {
  const name = String(req.body?.name || "").trim();
  const mobile = normalizeMobile(req.body?.mobile);
  const password = String(req.body?.password || "");

  if (name.length < 2) return res.status(400).json({ error: "اكتب الاسم بالكامل." });
  if (!MOBILE_RE.test(mobile)) return res.status(400).json({ error: "رقم الموبايل غير صحيح. اكتب 11 رقمًا يبدأ بـ 01." });
  if (password.length < 6) return res.status(400).json({ error: "كلمة السر يجب أن تكون 6 حروف أو أرقام على الأقل." });

  const exists = await prisma.user.findUnique({ where: { mobile } });
  if (exists) {
    if (exists.status === "deleted") {
      return res.status(409).json({ error: "هذا الرقم محظور ولا يمكن استخدامه مرة أخرى." });
    }
    return res.status(409).json({ error: "هذا الرقم مسجل بالفعل. سجل الدخول أو انتظر التفعيل." });
  }

  await prisma.user.create({
    data: { name, mobile, password: hashPassword(password), role: "user", status: "pending", createdAt: nowIso() },
  });

  res.status(201).json({
    ok: true,
    message: "تم تسجيلك بنجاح. انتظر تفعيل الإدارة خلال ساعتين.",
    price: SUB_PRICE,
    instapay: INSTAPAY,
  });
}));

app.post("/api/auth/login", wrap(async (req, res) => {
  const mobile = normalizeMobile(req.body?.mobile);
  const password = String(req.body?.password || "");
  if (!MOBILE_RE.test(mobile)) return res.status(400).json({ error: "رقم الموبايل غير صحيح." });

  const row = await prisma.user.findUnique({ where: { mobile } });
  if (row && row.status === "deleted") {
    return res.status(403).json({ error: "تم إلغاء هذا الحساب ولا يمكن الدخول به مرة أخرى." });
  }
  if (!row || !checkPassword(password, row.password)) {
    return res.status(401).json({ error: "رقم الموبايل أو كلمة السر غير صحيحة." });
  }
  if (row.status === "pending") {
    return res.status(403).json({ error: "حسابك بانتظار التفعيل من الإدارة. انتظر حتى ساعتين." });
  }
  if (row.status === "suspended") {
    return res.status(403).json({ error: "تم إيقاف حسابك. تواصل مع الإدارة." });
  }

  await prisma.user.update({ where: { id: row.id }, data: { lastLoginAt: nowIso() } });
  await startSession(res, row.id);
  res.json({ user: publicUser(row) });
}));

app.post("/api/auth/logout", wrap(async (req, res) => {
  await endSession(req, res);
  res.json({ ok: true });
}));

app.get("/api/auth/me", wrap(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: "لا يوجد تسجيل دخول." });
  res.json({ user: publicUser(user), price: SUB_PRICE, instapay: INSTAPAY });
}));

/* admin routes */

app.get("/api/admin/users", requireAdmin, wrap(async (req, res) => {
  const rows = await prisma.user.findMany({
    where: { role: { not: "super_admin" } },
    orderBy: { createdAt: "desc" },
  });
  const users = rows.map(publicUser).sort((a, b) => {
    const p = (u) => (u.status === "pending" ? 0 : 1);
    if (p(a) !== p(b)) return p(a) - p(b);
    return String(b.createdAt).localeCompare(String(a.createdAt));
  });
  res.json({
    items: users,
    counts: {
      all: users.length,
      pending: users.filter((u) => u.status === "pending").length,
      active: users.filter((u) => u.status === "active").length,
      suspended: users.filter((u) => u.status === "suspended").length,
      deleted: users.filter((u) => u.status === "deleted").length,
    },
    price: SUB_PRICE,
    instapay: INSTAPAY,
    subDays: SUB_DAYS,
  });
}));

async function targetUser(id, res) {
  const row = await prisma.user.findUnique({ where: { id } });
  if (!row || row.role === "super_admin") {
    res.status(404).json({ error: "المستخدم غير موجود." });
    return null;
  }
  return row;
}

app.post("/api/admin/users/:id/activate", requireAdmin, wrap(async (req, res) => {
  const row = await targetUser(int(req.params.id, 0, 0, 1e9), res);
  if (!row) return;
  const now = Date.now();
  const base = row.subEnd && Date.parse(row.subEnd) > now ? Date.parse(row.subEnd) : now;
  const updated = await prisma.user.update({
    where: { id: row.id },
    data: {
      status: "active",
      activatedAt: row.activatedAt || nowIso(),
      subStart: new Date(now).toISOString(),
      subEnd: new Date(base + SUB_DAYS * 86400000).toISOString(),
      deletedAt: null,
    },
  });
  res.json({ ok: true, user: publicUser(updated) });
}));

app.post("/api/admin/users/:id/renew", requireAdmin, wrap(async (req, res) => {
  const row = await targetUser(int(req.params.id, 0, 0, 1e9), res);
  if (!row) return;
  const now = Date.now();
  const base = row.subEnd && Date.parse(row.subEnd) > now ? Date.parse(row.subEnd) : now;
  const updated = await prisma.user.update({
    where: { id: row.id },
    data: {
      status: "active",
      subStart: row.subStart || new Date(now).toISOString(),
      subEnd: new Date(base + SUB_DAYS * 86400000).toISOString(),
    },
  });
  res.json({ ok: true, user: publicUser(updated) });
}));

app.post("/api/admin/users/:id/reset-period", requireAdmin, wrap(async (req, res) => {
  const row = await targetUser(int(req.params.id, 0, 0, 1e9), res);
  if (!row) return;
  const updated = await prisma.user.update({
    where: { id: row.id },
    data: { subStart: null, subEnd: null, activatedAt: null, status: "pending" },
  });
  res.json({ ok: true, user: publicUser(updated) });
}));

app.post("/api/admin/users/:id/suspend", requireAdmin, wrap(async (req, res) => {
  const row = await targetUser(int(req.params.id, 0, 0, 1e9), res);
  if (!row) return;
  const updated = await prisma.user.update({ where: { id: row.id }, data: { status: "suspended" } });
  await prisma.session.deleteMany({ where: { userId: row.id } });
  res.json({ ok: true, user: publicUser(updated) });
}));

app.post("/api/admin/users/:id/reset-password", requireAdmin, wrap(async (req, res) => {
  const row = await targetUser(int(req.params.id, 0, 0, 1e9), res);
  if (!row) return;
  const password = newPassword();
  await prisma.user.update({ where: { id: row.id }, data: { password: hashPassword(password) } });
  await prisma.session.deleteMany({ where: { userId: row.id } });
  res.json({ ok: true, password, mobile: row.mobile });
}));

app.delete("/api/admin/users/:id", requireAdmin, wrap(async (req, res) => {
  const row = await targetUser(int(req.params.id, 0, 0, 1e9), res);
  if (!row) return;
  await prisma.user.update({ where: { id: row.id }, data: { status: "deleted", deletedAt: nowIso() } });
  await prisma.session.deleteMany({ where: { userId: row.id } });
  res.json({ ok: true });
}));

app.get("/api/admin/status", requireAdmin, wrap(async (req, res) => {
  const now = nowIso();
  let db = null;
  try {
    const [messages, chats, users, media, sessions, activeSessions, pendingUsers, deletedUsers] = await Promise.all([
      prisma.message.count(),
      prisma.chat.count(),
      prisma.user.count(),
      prisma.media.count(),
      prisma.session.count(),
      prisma.session.count({ where: { expiresAt: { gt: now } } }),
      prisma.user.count({ where: { status: "pending" } }),
      prisma.user.count({ where: { status: "deleted" } }),
    ]);
    db = { messages, chats, users, media, sessions, activeSessions, pendingUsers, deletedUsers };
  } catch (err) {
    db = { error: String(err.message).slice(0, 200) };
  }
  let dbHost = "not set";
  try { dbHost = new URL(process.env.DATABASE_URL || "").hostname || "unknown"; } catch { dbHost = "invalid url"; }
  res.json({
    ok: true,
    env: process.env.VERCEL ? "vercel" : "local",
    dbHost,
    db,
    server: {
      node: process.version,
      platform: process.platform,
      uptimeSeconds: Math.round(process.uptime()),
      memory: {
        rss: process.memoryUsage().rss,
        heapUsed: process.memoryUsage().heapUsed,
        heapTotal: process.memoryUsage().heapTotal,
      },
      now,
    },
  });
}));

app.get("/api/admin/whatsapp/status", requireAdmin, wrap(async (req, res) => {
  res.json({ ok: true, scanning: false, groups: [], selected: [] });
}));

/* chat data routes */

app.get("/api/chats", requireUser, wrap(async (req, res) => {
  const [chats, messageCounts, mediaMessageCounts, mediaFileCounts] = await Promise.all([
    prisma.chat.findMany({ orderBy: { id: "asc" } }),
    prisma.message.groupBy({ by: ["chatId"], _count: { _all: true } }),
    prisma.message.groupBy({ by: ["chatId"], where: { isMedia: 1 }, _count: { _all: true } }),
    prisma.media.groupBy({ by: ["chatId"], _count: { _all: true } }),
  ]);
  const m = new Map(messageCounts.map((r) => [r.chatId, r._count._all]));
  const mm = new Map(mediaMessageCounts.map((r) => [r.chatId, r._count._all]));
  const mf = new Map(mediaFileCounts.map((r) => [r.chatId, r._count._all]));
  const items = chats
    .map((c) => ({
      id: c.id,
      name: c.name,
      messages: m.get(c.id) || 0,
      media_messages: mm.get(c.id) || 0,
      media_files: mf.get(c.id) || 0,
    }))
    .sort((a, b) => b.messages - a.messages);
  res.json({ items });
}));

// The data does not change, so keep the numbers for a few minutes.
let statsCache = { at: 0, row: null };
const searchCache = new Map();

app.get("/api/stats", requireUser, wrap(async (req, res) => {
  if (statsCache.row && Date.now() - statsCache.at < 300000) return res.json(statsCache.row);
  const [row] = await prisma.$queryRaw`
    SELECT
      (SELECT COUNT(*) FROM messages)::int AS messages,
      (SELECT COUNT(*) FROM messages WHERE is_media = 1)::int AS media_messages,
      (SELECT COUNT(*) FROM media)::int AS media_files,
      (SELECT COUNT(*) FROM chats)::int AS chats,
      (SELECT COUNT(DISTINCT sender_phone) FROM messages WHERE sender_phone IS NOT NULL)::int AS phones,
      (SELECT COUNT(DISTINCT sender) FROM messages WHERE sender IS NOT NULL)::int AS senders,
      (SELECT MIN(sent_date) FROM messages) AS first_date,
      (SELECT MAX(sent_date) FROM messages) AS last_date
  `;
  statsCache = { at: Date.now(), row };
  res.json(row);
}));

app.get("/api/messages", requireUser, wrap(async (req, res) => {
  const page = int(req.query.page, 1, 1, 1e9);
  const perPage = int(req.query.perPage, 20, 1, 100);
  const q = String(req.query.q || "").trim();
  const chatId = req.query.chatId ? int(req.query.chatId, 1, 1, 1e9) : null;
  const order = req.query.order === "asc" ? "asc" : "desc";

  const where = {};
  if (chatId) where.chatId = chatId;
  if (q) {
    where.OR = [
      { body: { contains: q, mode: "insensitive" } },
      { sender: { contains: q, mode: "insensitive" } },
      { senderPhone: { contains: q, mode: "insensitive" } },
      { phones: { contains: q, mode: "insensitive" } },
    ];
  }

  // A full text scan is slow, so keep the last searches for a few minutes.
  const cacheKey = `${chatId}|${q}|${order}|${page}|${perPage}`;
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 300000) return res.json(cached.payload);

  const [total, rows] = await Promise.all([
    prisma.message.count({ where }),
    prisma.message.findMany({
      where,
      include: { chat: { select: { name: true } } },
      orderBy: [{ sentAt: order }, { id: order }],
      skip: (page - 1) * perPage,
      take: perPage,
    }),
  ]);

  const payload = {
    page,
    perPage,
    total,
    pages: Math.max(1, Math.ceil(total / perPage)),
    order: order.toUpperCase(),
    items: rows.map((m) => ({
      id: m.id,
      chat_id: m.chatId,
      chat_name: m.chat.name,
      sent_at: m.sentAt,
      sent_date: m.sentDate,
      sender: m.sender,
      sender_phone: m.senderPhone,
      body: m.body,
      is_media: m.isMedia,
      is_deleted: m.isDeleted,
      is_system: m.isSystem,
    })),
  };

  if (searchCache.size > 80) searchCache.clear();
  searchCache.set(cacheKey, { at: Date.now(), payload });
  res.json(payload);
}));

app.get("/api/media", requireUser, wrap(async (req, res) => {
  const page = int(req.query.page, 1, 1, 1e9);
  const perPage = int(req.query.perPage, 24, 1, 100);
  const kind = String(req.query.kind || "");
  const where = kind ? { kind } : {};
  const [total, rows] = await Promise.all([
    prisma.media.count({ where }),
    prisma.media.findMany({
      where,
      include: { chat: { select: { name: true } } },
      orderBy: [{ fileDate: "desc" }, { id: "desc" }],
      skip: (page - 1) * perPage,
      take: perPage,
    }),
  ]);
  res.json({
    page,
    perPage,
    total,
    pages: Math.max(1, Math.ceil(total / perPage)),
    items: rows.map((md) => ({
      id: md.id,
      filename: md.filename,
      kind: md.kind,
      size_bytes: md.sizeBytes,
      file_date: md.fileDate,
      message_id: md.messageId,
      chat_id: md.chatId,
      chat_name: md.chat?.name ?? null,
    })),
  });
}));

const TYPES = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
  ".gif": "image/gif", ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
  ".opus": "audio/ogg", ".mp3": "audio/mpeg", ".pdf": "application/pdf",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
  ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".html": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".ico": "image/x-icon",
};

app.get("/media/:name", requireUser, (req, res) => {
  const file = basename(req.params.name);
  const full = join(MEDIA_DIR, file);
  if (!existsSync(full) || !statSync(full).isFile()) return res.status(404).send("Not found");
  res.type(TYPES[extname(file).toLowerCase()] || "application/octet-stream");
  res.setHeader("cache-control", "public, max-age=86400");
  res.sendFile(full);
});

if (existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR, {
    setHeaders(res, path) {
      const type = TYPES[extname(path).toLowerCase()];
      if (type) res.setHeader("content-type", type);
    },
  }));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/") || req.path.startsWith("/media/")) return next();
    res.sendFile(join(DIST_DIR, "index.html"));
  });
} else {
  app.get("/", (req, res) => {
    res.status(503).send("Run npm run build first, then start the server.");
  });
}

// One error handler for every async route.
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "حدث خطأ في الخادم. حاول مرة أخرى." });
});

seedAdmin().catch((err) => console.error("Seed failed:", err.message));

// Only listen when run directly (local dev). On Vercel the app is exported.
if (!process.env.VERCEL) {
  app.listen(PORT, "127.0.0.1", () => {
    console.log(`API and app on http://127.0.0.1:${PORT}`);
  });
}

export default app;
