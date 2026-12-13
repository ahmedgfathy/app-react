#!/usr/bin/env bun
// Remove duplicate message rows. Two rows are duplicates when every data column is equal.
// The row with the lowest id is kept. The database is backed up first.
// Run with --apply to delete. Without it, only a report is printed.
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { existsSync, mkdirSync } from "node:fs";

const APP = import.meta.dir;
const DB_DIR = join(APP, "db");
const DB_PATH = join(DB_DIR, "chat.db");
const APPLY = process.argv.includes("--apply");

const db = new Database(DB_PATH);
const before = db.query("SELECT COUNT(*) AS n FROM messages").get().n;
console.log("messages before:", before);

const dupGroups = db
  .query(
    `SELECT COUNT(*) AS groups_, SUM(n - 1) AS extra FROM (
       SELECT COUNT(*) AS n FROM messages
       GROUP BY chat_id, sent_at, sent_date, COALESCE(sender, ''), COALESCE(sender_phone, ''),
                body, is_media, is_deleted, is_system, COALESCE(phones, '')
       HAVING COUNT(*) > 1
     )`
  )
  .get();
console.log("exact duplicate groups:", dupGroups.groups_, "extra rows:", dupGroups.extra || 0);

// Same message text in different chats: not a full-row duplicate. Report only.
const crossChat = db
  .query(
    `SELECT COUNT(*) AS n FROM (
       SELECT sent_at, COALESCE(sender, ''), body, COUNT(DISTINCT chat_id) AS chats
       FROM messages GROUP BY sent_at, sender, body HAVING chats > 1
     )`
  )
  .get().n;
console.log("same text in more than one chat (kept):", crossChat);

const sample = db
  .query(
    `SELECT chat_id, sent_at, substr(COALESCE(sender,''),1,20) AS sender, substr(body,1,40) AS body, COUNT(*) AS n
     FROM messages
     GROUP BY chat_id, sent_at, sent_date, COALESCE(sender, ''), COALESCE(sender_phone, ''),
              body, is_media, is_deleted, is_system, COALESCE(phones, '')
     HAVING COUNT(*) > 1 ORDER BY n DESC LIMIT 5`
  )
  .all();
console.log("largest duplicate groups:");
for (const r of sample) console.log(" ", r.n, r.chat_id, r.sent_at, r.sender, "|", r.body);

if (!APPLY) {
  console.log("\ndry run only. Run with --apply to delete the extra rows.");
  db.close();
  process.exit(0);
}

mkdirSync(DB_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backup = join(DB_DIR, `chat-backup-before-dedupe-${stamp}.db`);
const src = new Database(DB_PATH, { readonly: true });
src.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
src.close();
console.log("backup written:", backup);

db.exec("BEGIN");
const deleted = db
  .query(
    `DELETE FROM messages WHERE id NOT IN (
       SELECT MIN(id) FROM messages
       GROUP BY chat_id, sent_at, sent_date, COALESCE(sender, ''), COALESCE(sender_phone, ''),
                body, is_media, is_deleted, is_system, COALESCE(phones, '')
     )`
  )
  .run().changes;
db.exec("COMMIT");

const after = db.query("SELECT COUNT(*) AS n FROM messages").get().n;
console.log("deleted:", deleted, "| messages after:", after, "| expected:", before - (dupGroups.extra || 0));
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
console.log("integrity:", db.query("PRAGMA integrity_check").get().integrity_check);
db.close();
