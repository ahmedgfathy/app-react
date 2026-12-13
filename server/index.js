// Express server for the chat archive. All data comes from Prisma Postgres.
import express from "express";
import { existsSync, statSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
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

// Use createRequire to make require() work in ESM mode
const { createRequire } = await import("module");
const require = createRequire(import.meta.url);

const SUB_DAYS = 30;
const SUB_PRICE = "100";
const INSTAPAY = "01104807751";
const VODAFONE_CASH = "01002778090";
const ADMIN_MOBILE = process.env.ADMIN_MOBILE || "01002778090";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "ZeroCall20!@H";
const SESSION_DAYS = 30;

const prisma = new PrismaClient();
const edgePath = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const browserExecutablePath = process.env.CHROME_EXECUTABLE_PATH || (existsSync(edgePath) ? edgePath : undefined);

/* ---------- small helpers ---------- */

function int(value, fallback, min, max) {
  const n = parseInt(value ?? "", 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

const nowIso = () => new Date().toISOString();

// Accept Arabic-Indic digits, spaces, dashes and a 20 country code.
function normalizeMobile(value) {
  const map = {
    "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
    "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
  };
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
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

/* ---------- WhatsApp client ---------- */

let waClient = null;
let waQrImage = null;
let waQrRaw = null;
let waState = process.env.VERCEL ? "disabled" : "initializing";
let waError = "";
let waGroups = [];
let waSelected = [];
let waStarting = false;
let waGroupRefreshPromise = null;
let waGroupsLoaded = false;
let waGroupsRefreshedAt = 0;

// Load previously selected groups from local storage
const WA_SEL_FILE = join(MEDIA_DIR, "whatsapp-selected.json");
try {
  if (existsSync(WA_SEL_FILE)) {
    const parsed = JSON.parse(readFileSync(WA_SEL_FILE, "utf8"));
    if (Array.isArray(parsed)) waSelected = parsed.filter((x) => typeof x === "string");
  }
} catch {}

function saveWaSelected() {
  try {
    mkdirSync(MEDIA_DIR, { recursive: true });
    writeFileSync(WA_SEL_FILE, JSON.stringify(waSelected), "utf8");
  } catch (e) {
    console.error("Save WA selection failed:", e.message);
  }
}

async function refreshWaGroups() {
  const client = waClient;
  if (!client || waState !== "ready") return;
  if (waGroupsLoaded && Date.now() - waGroupsRefreshedAt < 15000) return;
  if (waGroupRefreshPromise) return waGroupRefreshPromise;

  waGroupRefreshPromise = (async () => {
    try {
      const groups = await client.pupPage.evaluate(() => {
        const chats = window.require("WAWebCollections").Chat.getModelsArray();
        return chats
          .map((chat) => {
            const id = chat.id?._serialized;
            if (!id?.endsWith("@g.us")) return null;
            return { id, name: chat.formattedTitle || chat.name || id };
          })
          .filter(Boolean);
      });
      if (waClient !== client || waState !== "ready") return;
      waGroups = groups;
      waGroups.sort((a, b) => a.name.localeCompare(b.name, "ar"));
      waError = "";
      waGroupsLoaded = true;
      waGroupsRefreshedAt = Date.now();
      console.log("WhatsApp groups loaded:", waGroups.length);
    } catch (e) {
      if (waClient !== client) return;
      waError = String(e.message || e);
      waGroupsLoaded = true;
      waGroupsRefreshedAt = Date.now();
      console.error("WA groups load failed:", e);
    } finally {
      waGroupRefreshPromise = null;
    }
  })();
  return waGroupRefreshPromise;
}

function initWhatsApp() {
  if (process.env.VERCEL) {
    waState = "disabled";
    return;
  }
  if (waStarting || (waClient && ["initializing", "qr", "authenticated", "ready"].includes(waState))) return;

  waStarting = true;
  waError = "";
  waQrImage = null;
  waQrRaw = null;
  waGroups = [];
  waGroupsLoaded = false;
  waGroupsRefreshedAt = 0;
  waState = "initializing";
  const previousClient = waClient;
  waClient = null;

  void (async () => {
    try {
      if (previousClient) await previousClient.destroy();

      const { Client, LocalAuth } = require("whatsapp-web.js");
      const client = new Client({
        authStrategy: new LocalAuth({ clientId: "call-archive" }),
        puppeteer: {
          ...(browserExecutablePath ? { executablePath: browserExecutablePath } : {}),
          headless: true,
          args: ["--no-sandbox", "--disable-setuid-sandbox"],
        },
      });
      waClient = client;
      const isCurrentClient = () => waClient === client;

      client.on("qr", (qr) => {
        if (!isCurrentClient()) return;
        waQrRaw = qr;
        waState = "qr";
        waError = "";
        try {
          const QRCode = require("qrcode");
          QRCode.toDataURL(qr, { margin: 1, width: 320 })
            .then((url) => { if (isCurrentClient()) waQrImage = url; })
            .catch((e) => {
              if (!isCurrentClient()) return;
              waError = String(e.message || e);
              console.error("QR code generation failed:", e);
            });
        } catch (e) {
          waError = String(e.message || e);
          console.error("QR code generation failed:", e);
          waQrImage = null;
        }
        console.log("WhatsApp QR ready - scan with WhatsApp Business");
      });
      client.on("authenticated", () => {
        if (!isCurrentClient()) return;
        waState = "authenticated";
        waError = "";
        waQrRaw = null;
        waQrImage = null;
        console.log("WhatsApp authenticated");
      });
      client.on("ready", async () => {
        if (!isCurrentClient()) return;
        waState = "ready";
        waError = "";
        waQrRaw = null;
        waQrImage = null;
        console.log("WhatsApp client ready");
        await refreshWaGroups();
      });
      client.on("disconnected", (reason) => {
        if (!isCurrentClient()) return;
        waState = "disconnected";
        waQrRaw = null;
        waQrImage = null;
        waGroups = [];
        waGroupsLoaded = false;
        waGroupsRefreshedAt = 0;
        console.log("WhatsApp disconnected:", reason);
      });
      client.on("message", async (msg) => {
        if (!isCurrentClient()) return;
        // Save live messages to DB (only from selected groups)
        try {
          if (!msg.from) return;
          if (waSelected.length && !waSelected.includes(msg.from)) return;
          const chat = await msg.getChat().catch(() => null);
          if (!chat || !chat.isGroup) return;
          let chatRow = await prisma.chat.findFirst({ where: { name: chat.name || msg.from } });
          if (!chatRow) {
            const aggChat = await prisma.chat.aggregate({ _max: { id: true } });
            chatRow = await prisma.chat.create({ data: { id: (aggChat._max.id || 0) + 1, name: chat.name || msg.from, sourceFile: "whatsapp-live:" + msg.from } });
          }
          const chatId = chatRow.id;
          const contact = await msg.getContact().catch(() => null);
          const senderPhone = String(msg.author || msg.from || "").replace(/@.*$/, "").replace(/[^\d]/g, "") || null;
          const sender = contact?.pushname || contact?.name || senderPhone || "WhatsApp";
          const when = new Date((msg.timestamp || Math.floor(Date.now() / 1000)) * 1000);
          const bodyText = msg.body || "";
          const phonesFound = [...new Set(bodyText.match(/01[0125]\d{8}/g) || [])];
          const agg = await prisma.message.aggregate({ _max: { id: true } });
          const mid = (agg._max.id || 0) + 1;
          await prisma.message.create({
            data: {
              id: mid,
              chatId,
              sentAt: when.toISOString(),
              sentDate: when.toISOString().slice(0, 10),
              sender,
              senderPhone,
              body: bodyText,
              isMedia: msg.hasMedia ? 1 : 0,
              isDeleted: 0,
              isSystem: msg.type === "e2e_notification" ? 1 : 0,
              phones: phonesFound.length ? phonesFound.join(",") : null,
              lineNo: null,
            },
          });
          if (msg.hasMedia) {
            try {
              const media = await msg.downloadMedia();
              if (media && media.data) {
                const extMap = {
                  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
                  "video/mp4": "mp4", "video/quicktime": "mov", "audio/ogg": "opus", "audio/mpeg": "mp3",
                  "application/pdf": "pdf",
                };
                const ext = extMap[media.mimetype] || "bin";
                const fname = `live-${Date.now()}.${ext}`;
                mkdirSync(MEDIA_DIR, { recursive: true });
                writeFileSync(join(MEDIA_DIR, fname), Buffer.from(media.data, "base64"));
                await prisma.media.create({
                  data: { messageId: mid, chatId, filename: fname, storagePath: fname, kind: (media.mimetype || "").split("/")[0] || "file", sizeBytes: Math.floor(media.data.length * 0.75), fileDate: when.toISOString().slice(0, 10) },
                });
              }
            } catch (e) { console.error("WA media save failed:", e.message); }
          }
          console.log("WA live message saved:", chat.name, "-", sender);
        } catch (e) {
          console.error("WA save message failed:", e.message);
        }
      });
      try {
        await client.initialize();
      } catch (e) {
        if (!isCurrentClient()) return;
        if (["qr", "authenticated", "ready"].includes(waState)) {
          console.warn("WhatsApp initialization recovered after:", e.message);
          return;
        }
        waState = "error";
        waError = String(e.message || e);
        console.error("WhatsApp init failed:", e);
      }
    } catch (e) {
      waState = "error";
      waError = String(e.message || e);
      console.error("WhatsApp client init failed:", e);
    } finally {
      waStarting = false;
    }
  })();
}

if (!process.env.VERCEL) initWhatsApp();

app.get("/api/admin/whatsapp/qr", requireAdmin, wrap(async (req, res) => {
  res.json({ ok: !!waQrImage, status: waState, qr: waQrImage, error: waError });
}));

app.get("/api/admin/whatsapp/status", requireAdmin, wrap(async (req, res) => {
  if (waState === "ready") void refreshWaGroups();
  res.json({
    ok: true,
    status: waState,
    qr: waQrImage,
    hasQr: !!waQrRaw,
    groups: waGroups,
    groupsLoading: waState === "ready" && !waGroupsLoaded,
    selected: waSelected,
    error: waError,
  });
}));

app.post("/api/admin/whatsapp/start", requireAdmin, wrap(async (req, res) => {
  if (process.env.VERCEL) {
    return res.status(503).json({ error: "شغّل الخادم محليًا لربط واتساب.", status: "disabled" });
  }
  initWhatsApp();
  res.json({ ok: true, status: waState, qr: waQrImage, error: waError });
}));

app.post("/api/admin/whatsapp/select", requireAdmin, wrap(async (req, res) => {
  const ids = Array.isArray(req.body?.groupIds) ? req.body.groupIds.filter((x) => typeof x === "string") : [];
  waSelected = ids;
  saveWaSelected();
  res.json({ ok: true, selected: waSelected });
}));

app.post("/api/admin/whatsapp/logout", requireAdmin, wrap(async (req, res) => {
  if (waStarting) return res.status(409).json({ error: "انتظر حتى يكتمل الاتصال قبل تسجيل الخروج." });
  const client = waClient;
  waClient = null;
  waState = "disconnected";
  waQrImage = null;
  waQrRaw = null;
  waGroups = [];
  waGroupsLoaded = false;
  waGroupsRefreshedAt = 0;
  if (client) {
    try { await client.logout(); } catch (e) { console.error("WhatsApp logout failed:", e); }
    try { await client.destroy(); } catch (e) { console.error("WhatsApp client cleanup failed:", e); }
  }
  res.json({ ok: true, status: waState });
}));

/* ---------- auth routes ---------- */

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
    vodafoneCash: VODAFONE_CASH,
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
  res.json({ user: publicUser(user), price: SUB_PRICE, instapay: INSTAPAY, vodafoneCash: VODAFONE_CASH });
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
    vodafoneCash: VODAFONE_CASH,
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
  if (req.query.fresh !== "1" && statsCache.row && Date.now() - statsCache.at < 300000) return res.json(statsCache.row);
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

app.get("/api/messages/latest", requireUser, wrap(async (req, res) => {
  const latest = await prisma.message.aggregate({ _max: { id: true } });
  res.json({ id: latest._max.id || 0 });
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
  const fresh = req.query.fresh === "1";
  if (!fresh && cached && Date.now() - cached.at < 300000) return res.json(cached.payload);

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

/* ---------- start server ---------- */

await seedAdmin();

if (!process.env.VERCEL) {
  const server = app.listen(PORT, "127.0.0.1", () => {
    console.log(`API and app on http://127.0.0.1:${PORT}`);
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const client = waClient;
    waClient = null;
    if (client) {
      try { await client.destroy(); } catch (e) { console.error("WhatsApp shutdown failed:", e); }
    }
    try { await prisma.$disconnect(); } catch (e) { console.error("Prisma shutdown failed:", e); }
    server.close();
  };
  process.once("SIGINT", () => { void shutdown(); });
  process.once("SIGTERM", () => { void shutdown(); });
}

// Export app for Vercel serverless
export default app;