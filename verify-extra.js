#!/usr/bin/env bun
// Verify that every row from the extra sources exists in the database.
// A row is present when its time, sender and text (normalized) exist for that chat.
// Hash sets are used to keep memory low.
import { Database } from "bun:sqlite";
import { createReadStream, existsSync, readdirSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { join, basename, extname } from "node:path";
import { tmpdir } from "node:os";
import { readDocxText } from "./docx.js";

const APP = import.meta.dir;
const ROOT = join(APP, "..");
const BASE = join(ROOT, "data", "whatsexport");
const DB_PATH = join(APP, "db", "chat.db");
const DUMP = join(BASE, "whatsexport", "whatsapp_export.sql");

const db = new Database(DB_PATH, { readonly: true });
console.log("database messages:", db.query("SELECT COUNT(*) n FROM messages").get().n, "| chats:", db.query("SELECT COUNT(*) n FROM chats").get().n);

const norm = (t) =>
  String(t || "")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/<?\s*(?:media|image|video|audio|gif|sticker|document|contact card)\s+omitted\s*>?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

// Presence index: chat name + time + sender + text.
const chatNames = new Map(db.query("SELECT id, name FROM chats").all().map((c) => [c.id, c.name]));
const index = new Map(); // chatId -> Set(hash)
for (const row of db.query("SELECT chat_id, sent_at, sender, body FROM messages").iterate()) {
  let set = index.get(row.chat_id);
  if (!set) { set = new Set(); index.set(row.chat_id, set); }
  set.add(Bun.hash(`${row.sent_at}|${row.sender || ""}|${norm(row.body)}`));
}

function has(chatId, sentAt, sender, body) {
  const set = index.get(chatId);
  if (!set) return false;
  return set.has(Bun.hash(`${sentAt}|${sender || ""}|${norm(body)}`));
}

// Source helpers
const ISOLATES = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const LINE_RE =
  /^(\d{1,2})\/(\d{1,2})\/(\d{2,4}),\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?\s*[-–]\s*([\s\S]*)$/;

function doParse(text) {
  let day = 0, month = 0;
  for (const m of text.matchAll(/^(\d{1,2})\/(\d{1,2})\/\d{2,4},/gm)) {
    if (+m[1] > 12) day++;
    if (+m[2] > 12) month++;
  }
  const dayFirst = day > month;
  const out = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const clean = line.replace(ISOLATES, "");
    const m = LINE_RE.exec(clean);
    if (m) {
      const a = parseInt(m[1], 10), b = parseInt(m[2], 10);
      let mm, dd;
      if (dayFirst) { if (b > 12) { mm = b; dd = a; } else { dd = a; mm = b; } }
      else if (a > 12) { dd = a; mm = b; }
      else { mm = a; dd = b; }
      let year = parseInt(m[3], 10);
      if (m[3].length <= 2) year += 2000;
      let hour = parseInt(m[4], 10);
      const minute = parseInt(m[5], 10), second = m[6] ? parseInt(m[6], 10) : 0;
      const ap = (m[7] || "").toLowerCase().replace(/\./g, "");
      if (ap === "pm" && hour < 12) hour += 12;
      if (ap === "am" && hour === 12) hour = 0;
      if (mm < 1 || mm > 12 || dd < 1 || dd > 31) continue;
      const rest = m[8];
      const idx = rest.indexOf(": ");
      const sender = idx > 0 && idx <= 80 ? rest.slice(0, idx) : null;
      cur = {
        sent_at: `${year}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`,
        sender,
        body: idx > 0 && idx <= 80 ? rest.slice(idx + 2) : rest,
      };
      out.push(cur);
    } else if (cur && line.trim()) {
      cur.body += (cur.body ? "\n" : "") + line.replace(ISOLATES, "");
    }
  }
  return out;
}

const nameOfFile = (file) =>
  file.replace(/^WhatsApp Chat with /, "").replace(/\(\d+\)\.(txt|docx)$/i, "").replace(/\.(txt|docx)$/i, "").trim();

// Chat names may carry a trailing space in one source. Compare trimmed names.
const chatByName = new Map();
for (const c of db.query("SELECT id, name FROM chats ORDER BY id").all()) {
  const key = c.name.trim();
  if (!chatByName.has(key)) chatByName.set(key, c.id);
}
const findChat = { get: (name) => (chatByName.has(String(name || "").trim()) ? { id: chatByName.get(String(name || "").trim()) } : undefined) };

const results = [];
function check(label, chatName, rows) {
  const chat = findChat.get(chatName);
  let present = 0, missing = 0, empty = 0;
  const examples = [];
  for (const r of rows) {
    if (!norm(r.body)) { empty++; continue; }
    if (chat && has(chat.id, r.sent_at, r.sender, r.body)) present++;
    else { missing++; if (examples.length < 2) examples.push(`${r.sent_at}|${r.sender || ""}|${norm(r.body).slice(0, 80)}`); }
  }
  results.push({ label, rows: rows.length, present, missing, empty, examples, chat: chat?.id || null });
}

// 1. SQLite databases
for (const path of [
  join(BASE, "whatsexport", "WhatsApp exported", "whatsapp_all.db"),
  join(BASE, "whatsexport", "old", "original_rebuild_backup.db"),
]) {
  const src = new Database(path, { readonly: true });
  const byChat = new Map();
  for (const row of src.query("SELECT datetime, chat, sender_name, sender_mobile, message FROM messages").iterate()) {
    const name = (row.chat || "").trim();
    if (!byChat.has(name)) byChat.set(name, []);
    byChat.get(name).push({
      sent_at: row.datetime,
      sender: (row.sender_name || "").trim() || (row.sender_mobile || "").trim() || null,
      body: row.message,
    });
  }
  src.close();
  for (const [name, rows] of byChat) check(`sqlite ${basename(path)} :: ${name}`, name, rows);
}

// 2. zips
const zips = [];
const walkFind = (dir, want) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFind(full, want);
    else if (want.test(entry.name)) zips.push(full);
  }
};
const doneDir = join(BASE, "WhatsApp exported", "Done");
if (existsSync(doneDir)) walkFind(doneDir, /\.zip$/i);
const extractRoot = join(tmpdir(), "whats-verify-zips");
for (const zip of zips) {
  const out = join(extractRoot, `${basename(zip).replace(/[^\w\u0600-\u06FF]/g, "_")}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(out, { recursive: true });
  const run = Bun.spawnSync(["unzip", "-o", "-q", zip, "-d", out]);
  if (run.exitCode !== 0) { console.log("unzip failed:", zip); continue; }
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.txt$/i.test(entry.name)) files.push(full);
    }
  };
  walk(out);
  for (const f of files) {
    const text = readFileSyncSafe(f);
    if (text == null) continue;
    check(`zip ${basename(zip)} :: ${basename(f)}`, nameOfFile(basename(f)), doParse(text));
  }
}

import { readFileSync } from "node:fs";
function readFileSyncSafe(path) {
  try { return readFileSync(path, "utf8"); } catch { return null; }
}

// 3. txt folders
for (const dir of [
  join(doneDir, "txt"),
  join(doneDir, "TEXT"),
  join(doneDir, "txt2"),
]) {
  if (!existsSync(dir)) continue;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() || !/\.txt$/i.test(entry.name)) continue;
    const text = readFileSyncSafe(join(dir, entry.name));
    if (text == null) continue;
    check(`txt ${basename(dir)} :: ${entry.name}`, nameOfFile(entry.name), doParse(text));
  }
}
// 4. docx folder
const docxDir = join(doneDir, "word");
if (existsSync(docxDir)) {
  for (const entry of readdirSync(docxDir, { withFileTypes: true })) {
    if (entry.isDirectory() || !/\.docx$/i.test(entry.name)) continue;
    try {
      check(`docx :: ${entry.name}`, nameOfFile(entry.name), doParse(readDocxText(join(docxDir, entry.name))));
    } catch (e) {
      console.log("docx read failed:", entry.name);
    }
  }
}

// 5. PostgreSQL dump messages
if (existsSync(DUMP)) {
  const senders = new Map();
  const chats = new Map();
  let section = null;
  const unescape = (v) => {
    if (v === "\\N") return null;
    let out = "";
    for (let i = 0; i < v.length; i++) {
      const c = v[i];
      if (c !== "\\") { out += c; continue; }
      const n = v[++i];
      if (n === "t") out += "\t";
      else if (n === "n") out += "\n";
      else if (n === "r") out += "\r";
      else if (n === "b") out += "\b";
      else if (n === "f") out += "\f";
      else if (n === "v") out += "\v";
      else out += n ?? "";
    }
    return out;
  };
  let rl = createInterface({ input: createReadStream(DUMP, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    const copy = /^COPY public\.(chats|senders) \(/.exec(line);
    if (copy) { section = copy[1]; continue; }
    if (line === "\\.") { section = null; continue; }
    if (!section) continue;
    const f = line.split("\t").map(unescape);
    if (section === "chats") chats.set(f[0], f[1]);
    else if (section === "senders") senders.set(f[0], { name: f[1], mobile: f[2] });
  }
  const byChat = new Map();
  let inMessages = false;
  rl = createInterface({ input: createReadStream(DUMP, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!inMessages) { if (/^COPY public\.messages \(/.test(line)) inMessages = true; continue; }
    if (line === "\\.") { inMessages = false; continue; }
    const f = line.split("\t").map(unescape);
    if (f.length < 8) continue;
    const [, date, time, datetime, message, , chatId, senderId] = f;
    const name = chats.get(chatId) || "";
    if (!byChat.has(name)) byChat.set(name, []);
    const s = senders.get(senderId);
    byChat.get(name).push({
      sent_at: datetime || `${date}T${time}`,
      sender: (s?.name || "").trim() || (s?.mobile || "").trim() || null,
      body: message,
    });
  }
  for (const [name, rows] of byChat) check(`pg :: ${name}`, name, rows);
}

let missingTotal = 0, presentTotal = 0, emptyTotal = 0;
for (const r of results) {
  missingTotal += r.missing;
  presentTotal += r.present;
  emptyTotal += r.empty;
  if (r.missing > 0) {
    console.log(`MISSING ${String(r.missing).padStart(5)}/${String(r.rows).padStart(7)}  ${r.label}`);
    for (const e of r.examples) console.log("        ", e);
  }
}
console.log("\nsources:", results.length);
console.log({ rowsPresent: presentTotal, rowsMissing: missingTotal, rowsEmptySkipped: emptyTotal });
console.log(missingTotal === 0 ? "RESULT: 100% present" : "RESULT: some rows missing");
db.close();
