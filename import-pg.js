#!/usr/bin/env bun
// Import the PostgreSQL dump of the WhatsApp export into the app database.
// The dump uses COPY ... FROM stdin. Two passes: small tables first, then messages.
// Duplicates are skipped, so this can run again safely. A backup is written first.
import { Database } from "bun:sqlite";
import { createReadStream, existsSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";

const APP = import.meta.dir;
const ROOT = join(APP, "..");
const DUMP = join(ROOT, "data", "whatsexport", "whatsexport", "whatsapp_export.sql");
const DB_DIR = join(APP, "db");
const DB_PATH = join(DB_DIR, "chat.db");

if (!existsSync(DUMP)) {
  console.error("dump not found:", DUMP);
  process.exit(1);
}
if (!existsSync(DB_PATH)) {
  console.error("database not found:", DB_PATH);
  process.exit(1);
}

mkdirSync(DB_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backup = join(DB_DIR, `chat-backup-before-pg-${stamp}.db`);
{
  const src = new Database(DB_PATH, { readonly: true });
  src.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  src.close();
  console.log("backup written:", backup);
}

// COPY text format: \N is NULL, and \t \n \r \\ are escaped.
function unescapeField(value) {
  if (value === "\\N") return null;
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c !== "\\") { out += c; continue; }
    const n = value[++i];
    if (n === "t") out += "\t";
    else if (n === "n") out += "\n";
    else if (n === "r") out += "\r";
    else if (n === "b") out += "\b";
    else if (n === "f") out += "\f";
    else if (n === "v") out += "\v";
    else out += n ?? "";
  }
  return out;
}

async function eachLine(onLine) {
  const rl = createInterface({ input: createReadStream(DUMP, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) onLine(line);
}

// ---- pass 1: chats and senders ----
const chatNames = new Map();
const senders = new Map();
let section = null;
await eachLine((line) => {
  const copy = /^COPY public\.(chats|senders) \(/.exec(line);
  if (copy) { section = copy[1]; return; }
  if (line === "\\.") { section = null; return; }
  if (!section) return;
  const f = line.split("\t").map(unescapeField);
  if (section === "chats" && f.length >= 2) chatNames.set(f[0], f[1]);
  else if (section === "senders" && f.length >= 3) senders.set(f[0], { name: f[1], mobile: f[2] });
});
console.log("chats in dump:", chatNames.size, "| senders:", senders.size);

// ---- database sides ----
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

const chatIdMap = new Map();
for (const [pgId, name] of chatNames) {
  const clean = (name || "").trim() || `chat ${pgId}`;
  const found = findByName.get(clean);
  if (found) chatIdMap.set(pgId, found.id);
  else chatIdMap.set(pgId, Number(insertChat.run(clean, "whatsapp_export.sql").lastInsertRowid));
}

const MEDIA_TEXT_RE = /^<?\s*(media|image|video|audio|gif|sticker|document|contact card)\s+omitted\s*>?\.?$/i;
const DELETED_RE = /^(this message was deleted|you deleted this message)\.?$/i;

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

// ---- pass 2: messages ----
const before = db.query("SELECT COUNT(*) n FROM messages").get().n;
let read = 0, inserted = 0, duplicates = 0, empty = 0, skippedChat = 0;

db.exec("BEGIN");
let inMessages = false;
await eachLine((line) => {
  if (!inMessages) {
    if (/^COPY public\.messages \(/.test(line)) inMessages = true;
    return;
  }
  if (line === "\\.") { inMessages = false; return; }
  read++;
  const f = line.split("\t").map(unescapeField);
  if (f.length < 8) return;
  const [, date, time, datetime, message, isSystem, chatId, senderId] = f;
  const ourChat = chatIdMap.get(chatId);
  if (!ourChat) { skippedChat++; return; }
  const body = (message || "").trim();
  if (!body) { empty++; return; }
  const senderRow = senders.get(senderId);
  const sender = (senderRow?.name || "").trim() || (senderRow?.mobile || "").trim() || null;
  const phone = digitsOf(senderRow?.mobile);
  const isMedia = MEDIA_TEXT_RE.test(body);
  const isDeleted = DELETED_RE.test(body);
  const info = insertMsg.run(
    ourChat,
    datetime || `${date}T${time}`,
    date,
    sender,
    phone,
    body,
    isMedia ? 1 : 0,
    isDeleted ? 1 : 0,
    Number(isSystem) ? 1 : 0,
    phonesInBody(body, phone),
    null,
    ourChat,
    datetime || `${date}T${time}`,
    body,
    sender
  );
  if (info.changes) inserted++;
  else duplicates++;
  if (read % 100000 === 0) console.log("read", read, "inserted", inserted);
});
db.exec("COMMIT");

const after = db.query("SELECT COUNT(*) n FROM messages").get().n;
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
console.log({
  dumpRows: read,
  inserted,
  duplicates,
  emptySkipped: empty,
  chatMissing: skippedChat,
  messagesBefore: before,
  messagesAfter: after,
});
console.log("chats:", db.query("SELECT COUNT(*) n FROM chats").get().n);
console.log("integrity:", db.query("PRAGMA integrity_check").get().integrity_check);
db.close();
