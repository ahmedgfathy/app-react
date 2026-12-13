// Minimal DOCX reader. Reads word/document.xml from the zip and turns it into plain text.
import { readFileSync } from "node:fs";
import { readEntries, readEntry, decodeEntities } from "./xlsx.js";

export function readDocxText(path) {
  const buf = readFileSync(path);
  const entries = readEntries(buf);
  const xml = readEntry(buf, entries, "word/document.xml");
  if (!xml) throw new Error("no word/document.xml in " + path);
  let text = xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text);
}
