#!/usr/bin/env bun
// Add every WhatsApp .docx export in data/Chat to the database.
// One chat per file. It only adds rows and keeps duplicates. A backup is written first.
import { Database } from "bun:sqlite";
import { readdirSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readDocxText } from "./docx.js";

const APP = import.meta.dir;
const ROOT = join(APP, "..");
const SRC = join(ROOT, "data", "Chat");
const DB_DIR = join(APP, "db");
const DB_PATH = join(DB_DIR, "chat.db");

if (!existsSync(SRC)) {
  console.error("folder not found:", SRC);
  process.exit(1);
}
if (!existsSync(DB_PATH)) {
  console.error("database not found:", DB_PATH);
  process.exit(1);
}

mkdirSync(DB_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backup = join(DB_DIR, `chat-backup-before-docx-${stamp}.db`);
{
  const src = new Database(DB_PATH, { readonly: true });
  src.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  src.close();
  console.log("backup written:", backup);
}

const ISOLATES = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const NOT_BREAK = /\u00a0|\u202f/g;
const LINE_RE =
  /^(\d{1,2})\/(\d{1,2})\/(\d{2,4}),\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?\s*[-–]\s*([\s\S]*)$/;

function parseLine(rawLine, dayFirst) {
  const line = rawLine.replace(ISOLATES, "").replace(NOT_BREAK, " ");
  const m = LINE_RE.exec(line);
  if (!m) return null;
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
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let hour = parseInt(m[4], 10);
  const minute = parseInt(m[5], 10);
  const second = m[6] ? parseInt(m[6], 10) : 0;
  const ap = (m[7] || "").toLowerCase().replace(/\./g, "");
  if (ap === "pm" && hour < 12) hour += 12;
  if (ap === "am" && hour === 12) hour = 0;
  return {
    date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`,
    rest: m[8],
  };
}

function detectDayFirst(text) {
  let day = 0, month = 0;
  for (const m of text.matchAll(/^(\d{1,2})\/(\d{1,2})\/\d{2,4},/gm)) {
    if (+m[1] > 12) day++;
    if (+m[2] > 12) month++;
  }
  return day > month;
}

const MEDIA_TEXT_RE = /^<?\s*(media|image|video|audio|gif|sticker|document|contact card)\s+omitted\s*>?\.?$/i;
const DELETED_RE = /^(this message was deleted|you deleted this message)\.?$/i;

function splitSender(rest) {
  const idx = rest.indexOf(": ");
  if (idx > 0 && idx <= 80) {
    const sender = rest.slice(0, idx);
    if (!/[\n]/.test(sender)) return { sender, body: rest.slice(idx + 2) };
  }
  if (rest.trimEnd().endsWith(":")) return { sender: rest.trimEnd().slice(0, -1), body: "" };
  return { sender: null, body: rest };
}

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

const chatNameOfFile = (file) =>
  file.replace(/^WhatsApp Chat with /, "").replace(/\.docx$/i, "").trim();

const db = new Database(DB_PATH);
const findChat = db.query("SELECT id FROM chats WHERE source_file = ? LIMIT 1");
const nameTaken = db.query("SELECT 1 AS x FROM chats WHERE name = ? LIMIT 1");
const insertChat = db.query("INSERT INTO chats (name, source_file) VALUES (?, ?)");
const insertMsg = db.query(`INSERT INTO messages
  (chat_id, sent_at, sent_date, sender, sender_phone, body, is_media, is_deleted, is_system, phones, line_no)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

const before = db.query("SELECT COUNT(*) n FROM messages").get().n;
console.log("messages before:", before);

const files = readdirSync(SRC).filter((f) => /\.docx$/i.test(f)).sort();
console.log("docx files:", files.length);

for (const file of files) {
  const existing = findChat.get(file);
  let chatId;
  if (existing) {
    chatId = existing.id;
    console.log(`skip, already imported: ${file}`);
    continue;
  }
  let name = chatNameOfFile(file);
  if (nameTaken.get(name)) name = `${name} (DOCX)`;
  chatId = Number(insertChat.run(name, file).lastInsertRowid);

  const text = readDocxText(join(SRC, file));
  const dayFirst = detectDayFirst(text);
  const lines = text.split(/\r?\n/);
  const parsed = [];
  let current = null;
  let lineNo = 0;
  for (const line of lines) {
    lineNo++;
    const head = parseLine(line, dayFirst);
    if (head) {
      const { sender, body } = splitSender(head.rest);
      current = {
        sent_at: `${head.date}T${head.time}`,
        date: head.date,
        body,
        sender,
        phone: phoneOf(sender),
        is_system: sender ? 0 : 1,
        lineNo,
      };
      parsed.push(current);
    } else if (current && line.trim() !== "") {
      current.body += (current.body ? "\n" : "") + line;
    }
  }

  db.exec("BEGIN");
  for (const msg of parsed) {
    let body = msg.body.replace(ISOLATES, "").trim();
    body = body.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    const isMedia = MEDIA_TEXT_RE.test(body);
    const isDeleted = DELETED_RE.test(body);
    const finalBody = isMedia ? "" : body;
    insertMsg.run(
      chatId, msg.sent_at, msg.date, msg.sender, msg.phone, finalBody,
      isMedia ? 1 : 0, isDeleted ? 1 : 0, msg.is_system,
      phonesInBody(finalBody, msg.phone), msg.lineNo
    );
  }
  db.exec("COMMIT");
  console.log(`${file}: ${dayFirst ? "day/month" : "month/day"}, chat "${name}", lines ${lines.length}, messages ${parsed.length}`);
}

const after = db.query("SELECT COUNT(*) n FROM messages").get().n;
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
console.log("messages after:", after, "| added:", after - before);
console.log("chats:", db.query("SELECT COUNT(*) n FROM chats").get().n);
console.log("integrity:", db.query("PRAGMA integrity_check").get().integrity_check);
db.close();
