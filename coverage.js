// Report which source files have data in the database, and spot-check one message per file.
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { readXlsx } from "./xlsx.js";
import { readDocxText } from "./docx.js";

const APP = import.meta.dir;
const ROOT = join(APP, "..");
const DB = join(APP, "db", "chat.db");
const TXT_DIR = join(ROOT, "data", "done", "text");
const CHAT_DIR = join(ROOT, "data", "Chat");
const db = new Database(DB, { readonly: true });

const bySource = db.query("SELECT c.id, c.name, c.source_file, (SELECT COUNT(*) FROM messages m WHERE m.chat_id=c.id) n FROM chats c");
const chats = bySource.all();
const sourceMap = new Map(chats.map((c) => [c.source_file, c]));
const nameMap = new Map(chats.map((c) => [c.name, c]));

const nameOfTxt = (f) => f.replace(/^WhatsApp Chat with /, "").replace(/\(\d+\)\.txt$/, "").replace(/\.txt$/, "").trim();
const nameOfDocx = (f) => f.replace(/^WhatsApp Chat with /, "").replace(/\.docx$/i, "").trim();

function check(kind, file, name) {
  const exact = sourceMap.get(file);
  if (exact) return { state: "ok", chat: exact.id, n: exact.n, how: "own chat" };
  const merged = nameMap.get(name);
  if (merged) return { state: "ok", chat: merged.id, n: merged.n, how: "merged by name" };
  return { state: "MISSING", chat: null, n: 0, how: "" };
}

let missing = 0;
const report = [];

for (const f of readdirSync(CHAT_DIR).filter((x) => /\.xlsx$/i.test(x)).sort()) {
  if (/^combined_/i.test(f)) continue;
  const r = check("xlsx", f, f.replace(/\.xlsx$/i, ""));
  if (r.state !== "ok") missing++;
  report.push([f, r]);
}
for (const f of readdirSync(CHAT_DIR).filter((x) => /\.docx$/i.test(x)).sort()) {
  const r = check("docx", f, nameOfDocx(f));
  if (r.state !== "ok") missing++;
  report.push([f, r]);
}
for (const f of readdirSync(TXT_DIR).filter((x) => /\.txt$/i.test(x)).sort()) {
  const r = check("txt", f, nameOfTxt(f));
  if (r.state !== "ok") missing++;
  report.push([f, r]);
}

for (const [f, r] of report) {
  console.log(`${r.state.padEnd(8)} ${String(r.n).padStart(7)}  ${r.how.padEnd(14)} ${f}`);
}
const counts = report.reduce((a, [f]) => {
  const k = /\.txt$/i.test(f) ? "txt" : /\.docx$/i.test(f) ? "docx" : "xlsx";
  a[k] = (a[k] || 0) + 1;
  return a;
}, {});
console.log("files checked:", counts, "| missing:", missing);

// Spot check: find one message from each kind of source in the database.
function sampleTxt() {
  const f = readdirSync(TXT_DIR).filter((x) => /\.txt$/i.test(x)).sort()[0];
  const lines = readFileSync(join(TXT_DIR, f), "utf8").split(/\r?\n/);
  for (const line of lines) {
    const m = /^\d{1,2}\/\d{1,2}\/\d{2,4},.*?[-–]\s*(.+?):\s*(.+)$/.exec(line);
    if (m && m[2].trim().length > 5) return { file: f, sender: m[1].trim(), body: m[2].trim() };
  }
  return null;
}
function sampleDocx() {
  const f = readdirSync(CHAT_DIR).filter((x) => /\.docx$/i.test(x)).sort()[0];
  const text = readDocxText(join(CHAT_DIR, f));
  for (const line of text.split(/\r?\n/)) {
    const m = /^\d{1,2}\/\d{1,2}\/\d{2,4},.*?[-–]\s*(.+?):\s*(.+)$/.exec(line);
    if (m && m[2].trim().length > 5) return { file: f, sender: m[1].trim(), body: m[2].trim() };
  }
  return null;
}
function sampleXlsx() {
  const f = "WhatsApp_Group_Messages.xlsx";
  const rows = readXlsx(join(CHAT_DIR, f));
  const r = rows[5];
  return { file: f, sender: r[2], body: r[3].slice(0, 40) };
}

for (const s of [sampleTxt(), sampleDocx(), sampleXlsx()].filter(Boolean)) {
  const body = s.body.replace(/[\u200e\u200f\u202a-\u202e]/g, "").slice(0, 25);
  const hit = db
    .query("SELECT COUNT(*) n FROM messages WHERE body LIKE ? AND (sender = ? OR ? = '')")
    .get(`%${body}%`, s.sender, s.sender).n;
  console.log(`spot check ${s.file}: "${body}" -> rows ${hit}`);
}
db.close();
