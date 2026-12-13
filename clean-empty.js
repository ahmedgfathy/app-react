#!/usr/bin/env bun
// Delete message rows whose full text (body) is empty, for example media placeholders.
// A backup is written first. Run with --apply to delete.
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { mkdirSync } from "node:fs";

const APP = import.meta.dir;
const DB_DIR = join(APP, "db");
const DB_PATH = join(DB_DIR, "chat.db");
const APPLY = process.argv.includes("--apply");

const db = new Database(DB_PATH);
const before = db.query("SELECT COUNT(*) n FROM messages").get().n;
const empty = db.query("SELECT COUNT(*) n FROM messages WHERE TRIM(COALESCE(body, '')) = ''").get().n;
const emptyMedia = db.query("SELECT COUNT(*) n FROM messages WHERE TRIM(COALESCE(body, '')) = '' AND is_media = 1").get().n;
const emptySystem = db.query("SELECT COUNT(*) n FROM messages WHERE TRIM(COALESCE(body, '')) = '' AND is_system = 1").get().n;
const linked = db
  .query("SELECT COUNT(*) n FROM media md JOIN messages m ON m.id = md.message_id WHERE TRIM(COALESCE(m.body, '')) = ''")
  .get().n;

console.log({ messages: before, emptyRows: empty, ofWhichMedia: emptyMedia, ofWhichSystem: emptySystem, linkedMediaFiles: linked });

if (!APPLY) {
  console.log("dry run only. Run with --apply to delete these rows.");
  db.close();
  process.exit(0);
}

mkdirSync(DB_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backup = join(DB_DIR, `chat-backup-before-empty-${stamp}.db`);
const src = new Database(DB_PATH, { readonly: true });
src.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
src.close();
console.log("backup written:", backup);

db.exec("BEGIN");
const deleted = db.query("DELETE FROM messages WHERE TRIM(COALESCE(body, '')) = ''").run().changes;
db.exec("COMMIT");

const after = db.query("SELECT COUNT(*) n FROM messages").get().n;
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
console.log("deleted:", deleted, "| messages after:", after, "| expected:", before - empty);
console.log("integrity:", db.query("PRAGMA integrity_check").get().integrity_check);
db.close();
