#!/usr/bin/env bun
// Additive import of the plain WhatsApp .txt exports in data/done/text.
// It never deletes chats or messages: existing chats are kept and reused by name.
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync, existsSync, copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const APP = import.meta.dir;
const ROOT = join(APP, "..");
const SRC = join(ROOT, "data", "done", "text");
const DB_DIR = join(APP, "db");
const DB_PATH = join(DB_DIR, "chat.db");

if (!existsSync(SRC)) {
  console.error("Source folder missing:", SRC);
  process.exit(1);
}
if (!existsSync(DB_PATH)) {
  console.error("Database missing. Nothing to add to:", DB_PATH);
  process.exit(1);
}

mkdirSync(DB_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backup = join(DB_DIR, `chat-backup-before-text-${stamp}.db`);
{
  const src = new Database(DB_PATH, { readonly: true });
  src.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  src.close();
  console.log("backup written:", backup);
}

const db = new Database(DB_PATH);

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

// A first number above 12 can only be a day, so it decides the order of that file.
function detectDayFirst(text) {
  let day = 0, month = 0;
  for (const m of text.matchAll(/^(\d{1,2})\/(\d{1,2})\/\d{2,4},/gm)) {
    if (+m[1] > 12) day++;
    if (+m[2] > 12) month++;
  }
  if (day > month) return true;
  return false;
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
  const matches = body.match(/(?:\+?\d[\d\s\-()]{7,17}\d)/g) || [];
  for (const raw of matches) {
    const digits = raw.replace(/\D/g, "");
    if (digits.length < 9 || digits.length > 15) continue;
    if (exclude && digits === exclude) continue;
    found.add(digits);
  }
  return [...found].join(",");
}

const FILE_REF_RE =
  /([A-Za-z0-9][A-Za-z0-9_\-\s]*\.(?:jpe?g|png|webp|gif|mp4|mov|3gp|opus|mp3|m4a|ogg|pdf|docx?|xlsx?))\s*\(file attached\)/gi;

function chatNameOfFile(file) {
  return file.replace(/^WhatsApp Chat with /, "").replace(/\(\d+\)\.txt$/, "").replace(/\.txt$/, "").trim();
}

const insertChat = db.query("INSERT INTO chats (name, source_file) VALUES (?, ?)");
const findChat = db.query("SELECT id, source_file FROM chats WHERE name = ? ORDER BY id LIMIT 1");
const countChat = db.query("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ?");
const insertMsg = db.query(`
  INSERT INTO messages
    (chat_id, sent_at, sent_date, sender, sender_phone, body, is_media, is_deleted, is_system, phones, line_no)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
  WHERE NOT EXISTS (
    SELECT 1 FROM messages
    WHERE chat_id = ? AND sent_at = ? AND body = ? AND COALESCE(sender, '') = COALESCE(?, '')
  )`);

const files = readdirSync(SRC).filter((f) => f.toLowerCase().endsWith(".txt")).sort();
console.log("text files:", files.length);

const totals = { newChats: 0, reusedChats: 0, messages: 0, duplicates: 0, dayFirstFiles: 0, monthFirstFiles: 0 };

for (const file of files) {
  const text = readFileSync(join(SRC, file), "utf8");
  const lines = text.split(/\r?\n/);
  const dayFirst = detectDayFirst(text);
  if (dayFirst) totals.dayFirstFiles++;
  else totals.monthFirstFiles++;

  let chatId;
  const name = chatNameOfFile(file);
  const existing = findChat.get(name);
  if (existing) {
    chatId = existing.id;
    totals.reusedChats++;
    console.log(`reuse chat "${name}" (id ${chatId}) for ${file}`);
  } else {
    chatId = Number(insertChat.run(name, file).lastInsertRowid);
    totals.newChats++;
  }

  const before = countChat.get(chatId).n;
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
  let inserted = 0;
  for (const msg of parsed) {
    let body = msg.body.replace(ISOLATES, "").trim();
    body = body.replace(FILE_REF_RE, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    const isMedia = MEDIA_TEXT_RE.test(body);
    const isDeleted = DELETED_RE.test(body);
    const finalBody = isMedia ? "" : body;
    const info = insertMsg.run(
      chatId, msg.sent_at, msg.date, msg.sender, msg.phone, finalBody,
      isMedia ? 1 : 0, isDeleted ? 1 : 0, msg.is_system,
      phonesInBody(finalBody, msg.phone), msg.lineNo,
      chatId, msg.sent_at, finalBody, msg.sender
    );
    if (info.changes) inserted++;
    else totals.duplicates++;
  }
  db.exec("COMMIT");
  totals.messages += inserted;
  const after = countChat.get(chatId).n;
  console.log(
    `${file}: ${dayFirst ? "day/month" : "month/day"}, lines ${lines.length}, parsed ${parsed.length}, inserted ${inserted}, chat total ${before} -> ${after}`
  );
}

const counts = {
  chats: db.query("SELECT COUNT(*) AS n FROM chats").get().n,
  messages: db.query("SELECT COUNT(*) AS n FROM messages").get().n,
  first_date: db.query("SELECT MIN(sent_date) AS v FROM messages").get().v,
  last_date: db.query("SELECT MAX(sent_date) AS v FROM messages").get().v,
};
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
db.close();
console.log("import done:", { ...totals, ...counts });
