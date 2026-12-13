#!/usr/bin/env bun
// Import every other source under data/whatsexport:
//  - the two SQLite databases (messages table)
//  - every .zip in the Done folders (extracted to a temp folder first)
//  - the .txt folders: Done/txt, Done/TEXT, Done/txt2
//  - the .docx folder: Done/word
// It only adds rows, skips exact duplicates, and can run again safely.
import { Database } from "bun:sqlite";
import { readdirSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join, basename, extname } from "node:path";
import { tmpdir } from "node:os";
import { readDocxText } from "./docx.js";

const APP = import.meta.dir;
const ROOT = join(APP, "..");
const BASE = join(ROOT, "data", "whatsexport");
const DB_DIR = join(APP, "db");
const DB_PATH = join(DB_DIR, "chat.db");

const SQLITE_DBS = [
  join(BASE, "whatsexport", "WhatsApp exported", "whatsapp_all.db"),
  join(BASE, "whatsexport", "old", "original_rebuild_backup.db"),
];
const ZIP_ROOTS = [join(BASE, "WhatsApp exported", "Done")];
const TXT_DIRS = [
  join(BASE, "WhatsApp exported", "Done", "txt"),
  join(BASE, "WhatsApp exported", "Done", "TEXT"),
  join(BASE, "WhatsApp exported", "Done", "txt2"),
];
const DOCX_DIRS = [join(BASE, "WhatsApp exported", "Done", "word")];

if (!existsSync(DB_PATH)) {
  console.error("database not found:", DB_PATH);
  process.exit(1);
}

mkdirSync(DB_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backup = join(DB_DIR, `chat-backup-before-extra-${stamp}.db`);
{
  const src = new Database(DB_PATH, { readonly: true });
  src.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  src.close();
  console.log("backup written:", backup);
}

const db = new Database(DB_PATH);
const findByName = db.query("SELECT id FROM chats WHERE name = ? ORDER BY id LIMIT 1");
const insertChat = db.query("INSERT INTO chats (name, source_file) VALUES (?, ?)");
const insertMsg = db.query(`
  INSERT INTO messages
    (chat_id, sent_at, sent_date, sender, sender_phone, body, is_media, is_deleted, is_system, phones, line_no)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
  WHERE NOT EXISTS (
    SELECT 1 FROM messages
    WHERE chat_id = ? AND sent_at = ? AND body = ? AND COALESCE(sender, '') = COALESCE(?, '')
  )`);

const MEDIA_TEXT_RE = /^<?\s*(media|image|video|audio|gif|sticker|document|contact card)\s+omitted\s*>?\.?$/i;
const DELETED_RE = /^(this message was deleted|you deleted this message)\.?$/i;
const ISOLATES = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const NOT_BREAK = /\u00a0|\u202f/g;
const LINE_RE =
  /^(\d{1,2})\/(\d{1,2})\/(\d{2,4}),\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?\s*[-–]\s*([\s\S]*)$/;

function digitsOf(text) {
  const d = String(text || "").replace(/[^\d]/g, "");
  return d.length >= 9 && d.length <= 15 ? d : null;
}

function phonesInBody(body, exclude) {
  const found = new Set();
  for (const raw of String(body || "").match(/(?:\+?\d[\d\s\-()]{7,17}\d)/g) || []) {
    const digits = raw.replace(/\D/g, "");
    if (digits.length < 9 || digits.length > 15) continue;
    if (exclude && digits === exclude) continue;
    found.add(digits);
  }
  return [...found].join(",");
}

function chatIdFor(name, sourceFile) {
  const clean = (name || "").trim() || "بدون اسم";
  const found = findByName.get(clean);
  if (found) return found.id;
  return Number(insertChat.run(clean, sourceFile).lastInsertRowid);
}

function insertOne(chatId, sentAt, sender, phone, body, isSystem, lineNo) {
  const text = (body || "").trim();
  if (!text) return "empty";
  const isMedia = MEDIA_TEXT_RE.test(text);
  const isDeleted = DELETED_RE.test(text);
  const sentDate = sentAt.slice(0, 10);
  const info = insertMsg.run(
    chatId, sentAt, sentDate, sender, phone, text,
    isMedia ? 1 : 0, isDeleted ? 1 : 0, isSystem ? 1 : 0,
    phonesInBody(text, phone), lineNo,
    chatId, sentAt, text, sender
  );
  return info.changes ? "added" : "duplicate";
}

function dayFirstOf(text) {
  let day = 0, month = 0;
  for (const m of text.matchAll(/^(\d{1,2})\/(\d{1,2})\/\d{2,4},/gm)) {
    if (+m[1] > 12) day++;
    if (+m[2] > 12) month++;
  }
  return day > month;
}

function parseWhatsAppText(text) {
  const dayFirst = dayFirstOf(text);
  const out = [];
  let current = null;
  let lineNo = 0;
  for (const line of text.split(/\r?\n/)) {
    lineNo++;
    const clean = line.replace(ISOLATES, "").replace(NOT_BREAK, " ");
    const m = LINE_RE.exec(clean);
    if (m) {
      const a = parseInt(m[1], 10);
      const b = parseInt(m[2], 10);
      let month, day;
      if (dayFirst) {
        if (b > 12) { month = b; day = a; } else { day = a; month = b; }
      } else if (a > 12) {
        day = a; month = b;
      } else {
        month = a; day = b;
      }
      let year = parseInt(m[3], 10);
      if (m[3].length <= 2) year += 2000;
      let hour = parseInt(m[4], 10);
      const minute = parseInt(m[5], 10);
      const second = m[6] ? parseInt(m[6], 10) : 0;
      const ap = (m[7] || "").toLowerCase().replace(/\./g, "");
      if (ap === "pm" && hour < 12) hour += 12;
      if (ap === "am" && hour === 12) hour = 0;
      if (month < 1 || month > 12 || day < 1 || day > 31) continue;
      const rest = m[8];
      const idx = rest.indexOf(": ");
      const sender = idx > 0 && idx <= 80 ? rest.slice(0, idx) : null;
      const body = idx > 0 && idx <= 80 ? rest.slice(idx + 2) : rest;
      current = {
        sent_at: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`,
        sender,
        body,
        is_system: sender ? 0 : 1,
        lineNo,
      };
      out.push(current);
    } else if (current && line.trim() !== "") {
      current.body += (current.body ? "\n" : "") + line.replace(ISOLATES, "");
    }
  }
  return out;
}

const nameOfFile = (file) =>
  file.replace(/^WhatsApp Chat with /, "").replace(/\(\d+\)\.(txt|docx)$/i, "").replace(/\.(txt|docx)$/i, "").trim();

const totals = { added: 0, duplicates: 0, empty: 0 };

function importTextFile(path, label) {
  const text = readFileSync(path, "utf8");
  const chatId = chatIdFor(nameOfFile(basename(path)), basename(path));
  let added = 0, dup = 0, empty = 0;
  for (const msg of parseWhatsAppText(text)) {
    const r = insertOne(chatId, msg.sent_at, msg.sender, digitsOf(msg.sender), msg.body, msg.is_system, msg.lineNo);
    if (r === "added") added++;
    else if (r === "duplicate") dup++;
    else empty++;
  }
  totals.added += added;
  totals.duplicates += dup;
  totals.empty += empty;
  console.log(`${label}: ${basename(path)} -> chat ${chatId}, added ${added}, dup ${dup}, empty ${empty}`);
}

// ---- 1. SQLite databases ----
for (const path of SQLITE_DBS) {
  if (!existsSync(path)) { console.log("missing:", path); continue; }
  const src = new Database(path, { readonly: true });
  const before = db.query("SELECT COUNT(*) n FROM messages").get().n;
  console.log(`\n== ${path}`);
  let added = 0, dup = 0, empty = 0;
  const cache = new Map();
  for (const row of src.query("SELECT datetime, chat, sender_name, sender_mobile, message, is_system FROM messages").iterate()) {
    const chatName = (row.chat || "").trim() || "بدون اسم";
    let chatId = cache.get(chatName);
    if (!chatId) { chatId = chatIdFor(chatName, basename(path)); cache.set(chatName, chatId); }
    const sender = (row.sender_name || "").trim() || (row.sender_mobile || "").trim() || null;
    const r = insertOne(chatId, row.datetime, sender, digitsOf(row.sender_mobile), row.message, row.is_system, null);
    if (r === "added") added++;
    else if (r === "duplicate") dup++;
    else empty++;
  }
  src.close();
  totals.added += added;
  totals.duplicates += dup;
  totals.empty += empty;
  const after = db.query("SELECT COUNT(*) n FROM messages").get().n;
  console.log(`${basename(path)}: added ${added}, dup ${dup}, empty ${empty}, chat total ${before} -> ${after}`);
}

// ---- 2. zips ----
const extractDir = join(tmpdir(), "whats-extra-zips");
mkdirSync(extractDir, { recursive: true });
const zips = [];
for (const root of ZIP_ROOTS) {
  if (!existsSync(root)) continue;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.zip$/i.test(entry.name)) zips.push(full);
    }
  };
  walk(root);
}
console.log("\nzips found:", zips.length);
for (const zip of zips) {
  const out = join(extractDir, basename(zip).replace(/\.zip$/i, "").replace(/[^\w\u0600-\u06FF -]/g, "_") + "-" + Math.random().toString(36).slice(2, 7));
  mkdirSync(out, { recursive: true });
  const run = Bun.spawnSync(["unzip", "-o", "-q", zip, "-d", out]);
  if (run.exitCode !== 0) { console.log("unzip failed:", zip, run.stderr?.toString().slice(0, 200)); continue; }
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      const ext = extname(entry.name).toLowerCase();
      if (ext === ".txt") importTextFile(full, "zip");
      else if (ext !== ".txt") continue;
    }
  };
  walk(out);
}

// ---- 3. txt folders ----
for (const dir of TXT_DIRS) {
  if (!existsSync(dir)) { console.log("missing folder:", dir); continue; }
  console.log(`\n== ${dir}`);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) continue;
    if (/\.txt$/i.test(entry.name)) importTextFile(full, "txt");
  }
}

// ---- 4. docx folder ----
for (const dir of DOCX_DIRS) {
  if (!existsSync(dir)) { console.log("missing folder:", dir); continue; }
  console.log(`\n== ${dir}`);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory() || !/\.docx$/i.test(entry.name)) continue;
    const text = readDocxText(full);
    const chatId = chatIdFor(nameOfFile(entry.name), entry.name);
    let added = 0, dup = 0, empty = 0;
    for (const msg of parseWhatsAppText(text)) {
      const r = insertOne(chatId, msg.sent_at, msg.sender, digitsOf(msg.sender), msg.body, msg.is_system, msg.lineNo);
      if (r === "added") added++;
      else if (r === "duplicate") dup++;
      else empty++;
    }
    totals.added += added;
    totals.duplicates += dup;
    totals.empty += empty;
    console.log(`docx: ${entry.name} -> chat ${chatId}, added ${added}, dup ${dup}, empty ${empty}`);
  }
}

db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
console.log("\ntotals:", totals);
console.log("messages:", db.query("SELECT COUNT(*) n FROM messages").get().n, "| chats:", db.query("SELECT COUNT(*) n FROM chats").get().n);
console.log("integrity:", db.query("PRAGMA integrity_check").get().integrity_check);
db.close();
