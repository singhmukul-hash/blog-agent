/*
  A LangGraph store backed by SQLite, so long-term memory survives server restarts.

  Why: InMemoryStore keeps everything in RAM, so a restart wiped every user's memories, while
  conversations (in checkpoints.db) survived. Old threads still "knew" the user from their messages,
  but new threads knew nothing.

  It extends BaseStore, so the graph uses it exactly like InMemoryStore:
    store.put(namespace, key, value)   store.get(namespace, key)
    store.search(namespacePrefix, { filter, limit, offset })   store.delete(namespace, key)
  BaseStore turns all of those into batch([...operations]); batch() is the only method we implement.

  Table "store" in memory.db (project root):
    namespace  e.g. ["memories", "<userId>"], saved as "memories\u001f<userId>"
    key        e.g. a random id per fact
    value      JSON, e.g. {"category":"identity","content":"The user's name is Aarav."}

  Not supported: semantic search (search's `query` is ignored; results come back oldest first).
*/
import Database from "better-sqlite3";
import { BaseStore } from "@langchain/langgraph";

// joins namespace parts; a control character that won't appear in ids or names
const SEP = "\u001f";
const toNs = (parts) => parts.join(SEP);
const fromNs = (text) => text.split(SEP);

export class SqliteStore extends BaseStore {
    constructor(dbPath) {
        super();
        this.db = new Database(dbPath);
        this.db.pragma("journal_mode = WAL");
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS store (
                namespace  TEXT NOT NULL,
                key        TEXT NOT NULL,
                value      TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (namespace, key)
            );
        `);
        this.stmts = {
            get: this.db.prepare("SELECT * FROM store WHERE namespace = ? AND key = ?"),
            // keeps created_at on update
            upsert: this.db.prepare(`
                INSERT INTO store (namespace, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            `),
            delete: this.db.prepare("DELETE FROM store WHERE namespace = ? AND key = ?"),
            // prefix match without LIKE (LIKE treats "_" and "%" in ids as wildcards)
            search: this.db.prepare(`
                SELECT * FROM store
                WHERE namespace = ? OR substr(namespace, 1, length(?)) = ?
                ORDER BY created_at, rowid
            `),
            namespaces: this.db.prepare("SELECT DISTINCT namespace FROM store ORDER BY namespace"),
        };
    }

    toItem(row) {
        return {
            namespace: fromNs(row.namespace),
            key: row.key,
            value: JSON.parse(row.value),
            createdAt: new Date(row.created_at),
            updatedAt: new Date(row.updated_at),
        };
    }

    async batch(operations) {
        return operations.map((op) => {
            // PUT (value null = delete)
            if ("value" in op) {
                const ns = toNs(op.namespace);
                if (op.value === null) this.stmts.delete.run(ns, op.key);
                else {
                    const now = new Date().toISOString();
                    this.stmts.upsert.run(ns, op.key, JSON.stringify(op.value), now, now);
                }
                return undefined;
            }
            // GET
            if ("key" in op) {
                const row = this.stmts.get.get(toNs(op.namespace), op.key);
                return row ? this.toItem(row) : null;
            }
            // SEARCH (exact-match filter on value fields, then offset/limit)
            if ("namespacePrefix" in op) {
                const ns = toNs(op.namespacePrefix);
                let items = this.stmts.search.all(ns, ns + SEP, ns + SEP).map((row) => this.toItem(row));
                if (op.filter) {
                    items = items.filter((item) =>
                        Object.entries(op.filter).every(([field, wanted]) => item.value[field] === wanted));
                }
                const offset = op.offset ?? 0;BaseStore
                return items.slice(offset, offset + (op.limit ?? 10));
            }
            // LIST NAMESPACES
            let namespaces = this.stmts.namespaces.all().map((row) => fromNs(row.namespace));
            for (const { matchType, path } of op.matchConditions ?? []) {
                namespaces = namespaces.filter((ns) => {
                    const part = matchType === "prefix" ? ns.slice(0, path.length) : ns.slice(-path.length);
                    return part.length === path.length && path.every((p, i) => p === "*" || p === part[i]);
                });
            }
            if (op.maxDepth !== undefined) {
                namespaces = [...new Map(namespaces.map((ns) => {
                    const cut = ns.slice(0, op.maxDepth);
                    return [toNs(cut), cut];
                })).values()];
            }
            return namespaces.slice(op.offset ?? 0, (op.offset ?? 0) + (op.limit ?? 100));
        });
    }
}
