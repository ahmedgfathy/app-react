#!/usr/bin/env bun
// Add the two WhatsApp Excel exports in data/Chat to the database.
// It only adds rows. Existing chats are reused by source file, and duplicates are kept.
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import { readXlsx } from "./xlsx.js";

const APP = import.meta.dir;
const ROOT = join(APP, "..");
const DB_DIR = join(APP, "db");
const DB_PATH = join(DB_DIR, "chat.db");

// Only these two files. combined_17.xlsx and combined_3.xlsx are not chats and are skipped.
const SHEETS = [
  join(ROOT, "data", "Chat", "WhatsApp_Group_Messages (1).xlsx"),
  join(ROOT, "data", "Chat", "WhatsApp_Group_Messages.xlsx"),
];

for (const f of SHEETS) {
  if (!existsSync(f)) {
    console.error("file not found, import stopped:", f);
    process.exit(1);
  }
}
if (!existsSync(DB_PATH)) {
  console.error("database not found, import stopped:", DB_PATH);
  process.exit(1);
}

mkdirSync(DB_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backup = join(DB_DIR, `chat-backup-before-sheet-${stamp}.db`);
{
  const src = new Database(DB_PATH, { readonly: true });
  src.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  src.close();
  console.log("backup written:", backup);
}

function excelDate(value) {
  const serial = Number(value);
  if (!Number.isFinite(serial) || serial <= 0) return null;
  const ms = Math.round(Date.UTC(1899, 11, 30) + serial * 86400000);
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function excelTime(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  let seconds = Math.round((n % 1) * 86400);
  if (seconds >= 86400) seconds -= 86400;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const MEDIA_TEXT_RE = /^<?\s*(media|image|video|audio|gif|sticker|document|contact card)\s+omitted\s*>?\.?$/i;
const DELETED_RE = /^(this message was deleted|you deleted this message)\.?$/i;

function phoneOf(sender) {
  if (!sender) return null;
  const digits = sender.replace(/[^\d]/g, "");
  if (digits.length >= 9 && digits.length <= 15 && /^\+?[\d\s\-()]+$/.test(sender)) return digits;
  return null;
}

function phonesInBody(body, exclude) {
  const found = new Set();
  for (const raw of body.match(/(?:\+?\d[\d\s\-()]{7,17}\d)/g) || []) {
    const digits = raw.replace(/\D/g, "");
    if (digits.length < 9 || digits.length > 15) continue;
    if (exclude && digits === exclude) continue;
    found.add(digits);
  }
  return [...found].join(",");
}

const db = new Database(DB_PATH);
const findChat = db.query("SELECT id FROM chats WHERE source_file = ? ORDER BY id LIMIT 1");
const insertChat = db.query("INSERT INTO chats (name, source_file) VALUES (?, ?)");
const insertMsg = db.query(`INSERT INTO messages
  (chat_id, sent_at, sent_date, sender, sender_phone, body, is_media, is_deleted, is_system, phones, line_no)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

const totalBefore = db.query("SELECT COUNT(*) n FROM messages").get().n;
console.log("messages before:", totalBefore);

for (const file of SHEETS) {
  const base = file.split(/[\\/]/).pop();
  const rows = readXlsx(file);
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const iDate = header.indexOf("date");
  const iTime = header.indexOf("time");
  const iSender = header.indexOf("sender");
  const iMessage = header.indexOf("message");
  if (iDate < 0 || iSender < 0 || iMessage < 0) {
    console.error("unexpected columns, skipped:", base, header);
    continue;
  }

  let chat = findChat.get(base);
  let chatId;
  if (chat) {
    chatId = chat.id;
    console.log(`add to existing chat id ${chatId}: ${base}`);
  } else {
    chatId = Number(insertChat.run(base.replace(/\.xlsx$/i, ""), base).lastInsertRowid);
    console.log(`new chat id ${chatId}: ${base}`);
  }

  const before = db.query("SELECT COUNT(*) n FROM messages WHERE chat_id = ?").get(chatId).n;
  let inserted = 0;
  let skipped = 0;
  db.exec("BEGIN");
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r] || [];
    if (row.every((c) => !c || !String(c).trim())) continue;
    const date = excelDate(row[iDate]);
    if (!date) { skipped++; continue; }
    const time = (iTime >= 0 && excelTime(row[iTime])) || "00:00:00";
    const sender = (row[iSender] || "").trim() || null;
    let body = (row[iMessage] || "").replace(/\r\n/g, "\n").trim();
    const isMedia = MEDIA_TEXT_RE.test(body);
    const isDeleted = DELETED_RE.test(body);
    const finalBody = isMedia ? "" : body;
    insertMsg.run(
      chatId, `${date}T${time}`, date, sender, phoneOf(sender), finalBody,
      isMedia ? 1 : 0, isDeleted ? 1 : 0, sender ? 0 : 1,
      phonesInBody(finalBody, phoneOf(sender)), r + 1
    );
    inserted++;
  }
  db.exec("COMMIT");
  const after = db.query("SELECT COUNT(*) n FROM messages WHERE chat_id = ?").get(chatId).n;
  console.log(`${base}: rows ${rows.length - 1}, inserted ${inserted}, bad dates ${skipped}, chat ${before} -> ${after}`);
}

const totalAfter = db.query("SELECT COUNT(*) n FROM messages").get().n;
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
console.log("messages after:", totalAfter, "| added:", totalAfter - totalBefore);
console.log("integrity:", db.query("PRAGMA integrity_check").get().integrity_check);
db.close();
