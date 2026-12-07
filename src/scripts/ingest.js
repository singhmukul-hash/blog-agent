/*
  Ingest documents into the vector store.

    npm run ingest                  → ingest every .md / .txt file in docs/
    npm run ingest -- path/to/file  → ingest specific files

  Re-running is cheap: unchanged files are detected by a content hash and skipped
  (no embedding calls). Edited files are re-embedded and their old chunks replaced.
*/
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addDocument, listSources } from "../app/services/vectorStore.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const docsDir = path.join(root, "docs");
const EXTENSIONS = [".md", ".txt"];

let files = process.argv.slice(2).map(f => path.resolve(f));
if (files.length === 0) {
    const entries = await fs.readdir(docsDir, { recursive: true }).catch(() => []);
    files = entries
        .filter(f => EXTENSIONS.includes(path.extname(f).toLowerCase()))
        .map(f => path.join(docsDir, f));
}
if (files.length === 0) {
    console.log(`No ${EXTENSIONS.join("/")} files found in ${docsDir}`);
    process.exit(0);
}

for (const file of files) {
    const source = path.relative(root, file);   // stored as e.g. "docs/about.md"
    const text = await fs.readFile(file, "utf8");
    const { status, chunks } = await addDocument(source, text);
    console.log(`${status === "unchanged" ? "–" : "✔"} ${source}: ${status} (${chunks} chunks)`);
}

console.log("\nNow in the vector store:");
console.table(listSources());
