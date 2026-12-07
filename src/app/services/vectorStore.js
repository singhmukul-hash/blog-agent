/*
  VECTOR STORE: SQLite + sqlite-vec, for RAG over your own documents.

  How RAG works:
    INGEST (once per document):  text → split into chunks → embed each chunk → store vector + text
    SEARCH (on every question):  question → embed → find the chunks with the closest vectors
                                 → give those chunks to the LLM as context

  An embedding is a list of numbers (here 768) that captures a text's MEANING. Texts about
  similar things get vectors that are close together, so "how do I deploy?" finds a chunk
  about "deployment steps" even when they share no words. That's what keyword search can't do.

  Storage: rag.db at the project root:
    documents   one row per source: source, content_hash   (to detect unchanged files)
    chunks      normal table:  id, source, chunk_index, content   (the text)
    vec_chunks  vec0 virtual table (from sqlite-vec):  rowid = chunks.id, embedding float[768]

  Avoiding needless embedding: addDocument() hashes the text (SHA-256, instant and free).
  If the stored hash for that source is the same, the file hasn't changed → skip, no API call.
*/
import "dotenv/config";
import Database from "better-sqlite3";
import crypto from "node:crypto";
import * as sqliteVec from "sqlite-vec";
import { GoogleGenerativeAIEmbeddings } from "@langchain/google-genai";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIMENSIONS = 768;   // must match the vec_chunks column; changing it means re-ingesting everything
const EMBED_MODEL = "gemini-embedding-001";

// ---------- database ----------
const dbPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../rag.db");
const db = new Database(dbPath);
sqliteVec.load(db);              // adds the vec0 table type and vector functions to SQLite
db.pragma("journal_mode = WAL");

db.exec(`
    -- one row per ingested source; content_hash = SHA-256 of the full text at ingest time
    CREATE TABLE IF NOT EXISTS documents (
        source       TEXT PRIMARY KEY,
        content_hash TEXT NOT NULL,
        ingested_at  TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS chunks (
        id          INTEGER PRIMARY KEY,
        source      TEXT NOT NULL,          -- where it came from, e.g. "docs/about.md"
        chunk_index INTEGER NOT NULL,       -- position of the chunk inside that source
        content     TEXT NOT NULL,
        created_at  TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_chunks_source ON chunks(source);

    -- cosine distance: 0 = same meaning, larger = less related
    CREATE VIRTUAL TABLE IF NOT EXISTS vec_chunks USING vec0(
        embedding float[${DIMENSIONS}] distance_metric=cosine
    );
`);

// ---------- embeddings ----------
// Gemini embeds differently for "text to be found" vs "question doing the finding",
// which improves search quality, so there are two instances with different task types.
const docEmbedder = new GoogleGenerativeAIEmbeddings({
    apiKey: process.env.GEMINI_API_KEY,
    model: EMBED_MODEL,
    taskType: "RETRIEVAL_DOCUMENT",
    outputDimensionality: DIMENSIONS,
});
const queryEmbedder = new GoogleGenerativeAIEmbeddings({
    apiKey: process.env.GEMINI_API_KEY,
    model: EMBED_MODEL,
    taskType: "RETRIEVAL_QUERY",
    outputDimensionality: DIMENSIONS,
});

// Chunks of ~1000 characters with 150 overlap: small enough to be specific,
// big enough to keep context; the overlap stops a sentence being cut in half between chunks.
const splitter = new RecursiveCharacterTextSplitter({ chunkSize: 1000, chunkOverlap: 150 });

const toBlob = (vector) => new Float32Array(vector);   // sqlite-vec stores float32 arrays

// ---------- public API ----------

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

// Add or update one document. Returns { status, chunks }:
//   "unchanged": same content as last time → nothing embedded (no API calls)
//   "added" / "updated": embedded and stored (an update replaces the old chunks)
// Pass { force: true } to re-embed anyway, e.g. after changing the splitter settings.
export async function addDocument(source, text, { force = false } = {}) {
    const hash = sha256(text);
    const existing = db.prepare("SELECT content_hash FROM documents WHERE source = ?").get(source);

    if (existing && existing.content_hash === hash && !force) {
        const { n } = db.prepare("SELECT COUNT(*) AS n FROM chunks WHERE source = ?").get(source);
        return { status: "unchanged", chunks: n };
    }

    const pieces = await splitter.splitText(text);
    if (pieces.length === 0) return { status: "empty", chunks: 0 };

    const vectors = await docEmbedder.embedDocuments(pieces);   // one API call per 100 chunks

    // ⚠️ @langchain/google-genai SWALLOWS API errors here: a failed batch (e.g. 429 rate limit
    // on the free tier) comes back as empty [] vectors instead of throwing. Check every vector,
    // so a failure stops ingestion loudly instead of storing garbage.
    const bad = vectors.filter((v) => v.length !== DIMENSIONS).length;
    if (bad > 0) {
        throw new Error(
            `Embedding failed for ${bad}/${pieces.length} chunks of "${source}" (got empty vectors). ` +
            `Usually the Gemini free-tier rate limit (429): wait a minute and try again. Nothing was stored.`
        );
    }

    const insertChunk = db.prepare("INSERT INTO chunks (source, chunk_index, content) VALUES (?, ?, ?)");
    const insertVec = db.prepare("INSERT INTO vec_chunks (rowid, embedding) VALUES (?, ?)");

    // a transaction: either the whole document (chunks, vectors AND hash) is stored, or none of it.
    // The hash is saved last, so if embedding or storing fails, the next run tries again.
    db.transaction(() => {
        deleteSource(source);
        pieces.forEach((content, i) => {
            const { lastInsertRowid } = insertChunk.run(source, i, content);
            insertVec.run(BigInt(lastInsertRowid), toBlob(vectors[i]));   // same id links the two tables
        });
        db.prepare("INSERT INTO documents (source, content_hash) VALUES (?, ?)").run(source, hash);
    })();
    return { status: existing ? "updated" : "added", chunks: pieces.length };
}

// Find the k chunks closest in meaning to the query
export async function searchDocuments(query, k = 4) {
    const queryVector = await queryEmbedder.embedQuery(query);
    return db.prepare(`
        SELECT c.source, c.chunk_index, c.content, v.distance
        FROM vec_chunks v
        JOIN chunks c ON c.id = v.rowid
        WHERE v.embedding MATCH ? AND k = ?
        ORDER BY v.distance
    `).all(toBlob(queryVector), k);
}

export function deleteSource(source) {
    const ids = db.prepare("SELECT id FROM chunks WHERE source = ?").all(source).map(r => BigInt(r.id));
    const delVec = db.prepare("DELETE FROM vec_chunks WHERE rowid = ?");
    for (const id of ids) delVec.run(id);
    db.prepare("DELETE FROM chunks WHERE source = ?").run(source);
    db.prepare("DELETE FROM documents WHERE source = ?").run(source);
}

export function listSources() {
    return db.prepare(`
        SELECT source, COUNT(*) AS chunks, MAX(created_at) AS ingested_at
        FROM chunks GROUP BY source ORDER BY source
    `).all();
}
