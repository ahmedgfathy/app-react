#!/usr/bin/env bun
// Check every source file row by row against the database.
// A row matches when chat, time, sender and body are equal. Counts are compared as multisets,
// so repeated messages need the same number of rows in the database.
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readXlsx } from "./xlsx.js";
import { readDocxText } from "./docx.js";

const APP = import.meta.dir;
const ROOT = join(APP, "..");
const DB_PATH = join(APP, "db", "chat.db");
const TXT_DIR = join(ROOT, "data", "done", "text");
const CHAT_DIR = join(ROOT, "data", "Chat");

// Ignore invisible marks and repeated spaces when two texts are compared.
const norm = (text) =>
  String(text || "")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/[\u00a0\u202f]/g, " ")
    // A media marker can sit at the start of a message that also carries text.
    .replace(/<?\s*(?:media|image|video|audio|gif|sticker|document|contact card)\s+omitted\s*>?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

// DOCX and XLSX files may sit in data/Chat or in data/done/text.
const docxFiles = [...new Set([...readdirSync(CHAT_DIR), ...readdirSync(TXT_DIR)])]
  .filter((f) => /\.docx$/i.test(f))
  .sort();
const xlsxFiles = [...new Set([...readdirSync(CHAT_DIR), ...readdirSync(TXT_DIR)])]
  .filter((f) => /\.xlsx$/i.test(f) && !/^combined_/i.test(f))
  .sort();
function dirOf(file) {
  return readdirSync(TXT_DIR).includes(file) ? TXT_DIR : CHAT_DIR;
}

const db = new Database(DB_PATH, { readonly: true });
const chats = db.query("SELECT id, name, source_file FROM chats ORDER BY id").all();
const bySource = new Map();
const byName = new Map();
for (const c of chats) {
  if (c.source_file && !bySource.has(c.source_file)) bySource.set(c.source_file, c);
  if (!byName.has(c.name)) byName.set(c.name, c);
}

// Load every message into a per-chat multiset.
const counts = new Map(); // chatId -> Map(key -> count)
for (const row of db.query("SELECT chat_id, sent_at, sender, body FROM messages").iterate()) {
  if (!counts.has(row.chat_id)) counts.set(row.chat_id, new Map());
  const m = counts.get(row.chat_id);
  const key = `${row.sent_at}|${row.sender || ""}|${norm(row.body)}`;
  m.set(key, (m.get(key) || 0) + 1);
}
// A second copy of the counts, never reduced, to test that each distinct message still exists.
const presence = new Map();
for (const [chatId, m] of counts) presence.set(chatId, new Map(m));
const totalRows = db.query("SELECT COUNT(*) n FROM messages").get().n;
console.log("database messages:", totalRows, "| chats:", chats.length);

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
    sent_at: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`,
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
// Same rule as the importer: "<file> (file attached)" is a media row with no text.
const FILE_REF_RE =
  /([A-Za-z0-9][A-Za-z0-9_\-\s]*\.(?:jpe?g|png|webp|gif|mp4|mov|3gp|opus|mp3|m4a|ogg|pdf|docx?|xlsx?))\s*\(file attached\)/gi;

function splitSender(rest) {
  const idx = rest.indexOf(": ");
  if (idx > 0 && idx <= 80) {
    const sender = rest.slice(0, idx);
    if (!/[\n]/.test(sender)) return { sender, body: rest.slice(idx + 2) };
  }
  if (rest.trimEnd().endsWith(":")) return { sender: rest.trimEnd().slice(0, -1), body: "" };
  return { sender: null, body: rest };
}

function parseText(text) {
  const dayFirst = detectDayFirst(text);
  const lines = text.split(/\r?\n/);
  const out = [];
  let current = null;
  for (const line of lines) {
    const head = parseLine(line, dayFirst);
    if (head) {
      const { sender, body } = splitSender(head.rest);
      const clean = body
        .replace(ISOLATES, "")
        .replace(FILE_REF_RE, "")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      current = { sent_at: head.sent_at, sender, body: MEDIA_TEXT_RE.test(clean) ? "" : clean };
      out.push(current);
    } else if (current && line.trim() !== "") {
      current.body += (current.body ? "\n" : "") + line;
      current.body = current.body
        .replace(ISOLATES, "")
        .replace(FILE_REF_RE, "")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }
  }
  return out;
}

function excelDate(value) {
  const serial = Number(value);
  if (!Number.isFinite(serial) || serial <= 0) return null;
  const d = new Date(Math.round(Date.UTC(1899, 11, 30) + serial * 86400000));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}
function excelTime(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  let s = Math.round((n % 1) * 86400);
  if (s >= 86400) s -= 86400;
  return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

const nameOfTxt = (f) => f.replace(/^WhatsApp Chat with /, "").replace(/\(\d+\)\.txt$/, "").replace(/\.txt$/, "").trim();
const nameOfDocx = (f) => f.replace(/^WhatsApp Chat with /, "").replace(/\.docx$/i, "").trim();

function targetChat(file, name) {
  return bySource.get(file) || byName.get(name) || byName.get(`${name} (DOCX)`) || null;
}

const results = [];

function checkFile(kind, file, name, parsed) {
  const chat = targetChat(file, name);
  if (!chat) {
    results.push({ kind, file, state: "NO CHAT", parsed: parsed.length, matched: 0, empty: 0, missing: parsed.length });
    return;
  }
  const pool = new Map(counts.get(chat.id) || []);
  const seen = presence.get(chat.id) || new Map();
  let matched = 0, empty = 0, missing = 0;
  const keys = new Set();
  const lost = new Set();
  for (const msg of parsed) {
    if (msg.body.trim() === "") { empty++; continue; }
    const key = `${msg.sent_at}|${msg.sender || ""}|${norm(msg.body)}`;
    keys.add(key);
    if (!seen.has(key)) lost.add(key);
    const n = pool.get(key) || 0;
    if (n > 0) { pool.set(key, n - 1); matched++; }
    else missing++;
  }
  const distinct = keys.size;
  const distinctLost = lost.size;
  results.push({
    kind, file, chat: chat.id, parsed: parsed.length, empty, matched, missing,
    distinct, distinctLost,
    state: distinctLost === 0 ? "100%" : "LOST",
    examples: [...lost].slice(0, 3).map((k) => k.slice(0, 110)),
  });
}

// txt
for (const file of readdirSync(TXT_DIR).filter((f) => /\.txt$/i.test(f)).sort()) {
  const text = readFileSync(join(TXT_DIR, file), "utf8");
  checkFile("txt", file, nameOfTxt(file), parseText(text));
}
// docx
for (const file of docxFiles) {
  checkFile("docx", file, nameOfDocx(file), parseText(readDocxText(join(dirOf(file), file))));
}
// xlsx
for (const file of xlsxFiles) {
  const rows = readXlsx(join(dirOf(file), file));
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const iDate = header.indexOf("date");
  const iTime = header.indexOf("time");
  const iSender = header.indexOf("sender");
  const iMessage = header.indexOf("message");
  const parsed = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r] || [];
    if (row.every((c) => !c || !String(c).trim())) continue;
    const date = excelDate(row[iDate]);
    if (!date) continue;
    const time = (iTime >= 0 && excelTime(row[iTime])) || "00:00:00";
    const raw = (row[iMessage] || "").replace(/\r\n/g, "\n").trim();
    parsed.push({
      sent_at: `${date}T${time}`,
      sender: (row[iSender] || "").trim() || null,
      body: MEDIA_TEXT_RE.test(raw) ? "" : raw,
    });
  }
  checkFile("xlsx", file, file.replace(/\.xlsx$/i, ""), parsed);
}

// csv files, if any
const csvFiles = readdirSync(CHAT_DIR).filter((f) => /\.csv$/i.test(f));
console.log("csv files found:", csvFiles.length);

results.sort((a, b) => (a.kind === b.kind ? a.file.localeCompare(b.file) : a.kind.localeCompare(b.kind)));
let bad = 0;
for (const r of results) {
  if (r.state !== "100%") bad++;
  const line = `${r.state.padEnd(5)} ${r.kind.padEnd(4)} parsed ${String(r.parsed).padStart(6)} distinct ${String(r.distinct).padStart(6)} lost ${String(r.distinctLost).padStart(3)} extra-copies-removed ${String(r.missing).padStart(6)} empty-removed ${String(r.empty).padStart(5)}  ${r.file}`;
  console.log(line);
  if (r.examples?.length) for (const e of r.examples) console.log("        missing example:", e);
}
const byKind = {};
for (const r of results) {
  byKind[r.kind] ||= { files: 0, parsed: 0, distinct: 0, lost: 0, extraRemoved: 0, emptyRemoved: 0 };
  byKind[r.kind].files++;
  byKind[r.kind].parsed += r.parsed;
  byKind[r.kind].distinct += r.distinct;
  byKind[r.kind].lost += r.distinctLost;
  byKind[r.kind].extraRemoved += r.missing;
  byKind[r.kind].emptyRemoved += r.empty;
}
console.log("\nsummary:", byKind);
console.log("files:", results.length, "| files not at 100%:", bad);
db.close();
