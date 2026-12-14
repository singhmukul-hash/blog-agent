# Blog Agent – Specification

## 1. Purpose

Blog Agent is a chat assistant for a blog author. It answers questions from the author's own notes (RAG), searches the web, does arithmetic, calls external tools over MCP, and remembers facts about each user across conversations. Tools with outside effects need explicit human approval before they run.

## 2. Scope

**In scope:** a single-process Node.js server, a single-page chat UI, a streaming chat API, a LangGraph agent on Gemini, a local knowledge base, and persistent short- and long-term memory.

**Out of scope (currently):** authentication or authorization, multi-instance deployment, semantic search over long-term memory, automated tests, and a UI for managing documents.

## 3. Technology

| Concern | Choice |
|---|---|
| Runtime | Node.js, ES modules |
| HTTP | Express 5 |
| Agent framework | LangGraph (`@langchain/langgraph`) |
| LLM | Google Gemini `gemini-2.5-flash` via `@langchain/google-genai` |
| Embeddings | `gemini-embedding-001`, 768 dimensions |
| Persistence | SQLite (`better-sqlite3`, `sqlite-vec`, LangGraph `SqliteSaver`) |
| Tool protocol | MCP (`@langchain/mcp-adapters`, `@modelcontextprotocol/sdk`) |
| Web search | Tavily |

## 4. Configuration

| Variable | Required | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | yes | Chat model and embeddings |
| `TAVILY_API_KEY` | yes | Web search and stock price tool |
| `GITHUB_PERSONAL_ACCESS_TOKEN` | no | Enables the read-only GitHub MCP tools |
| `PORT` | no | HTTP port, default 8088 |
| `LANGSMITH_*` | no | Tracing |

The server must be started from the project root so that `dotenv` finds `.env`.

## 5. Functional requirements

### 5.1 Chat
- FR-1: The user sends a message with a `threadId` (conversation) and `userId` (person). Defaults are `default` and `default-user`.
- FR-2: The reply streams token by token.
- FR-3: The same `threadId` continues the same conversation, including after a server restart.

### 5.2 Tools
- FR-4: The agent can call these tools:
  - `calCulator`: add, subtract, multiply, divide.
  - `tavily_search`: web search.
  - `search_documents`: semantic search over the knowledge base.
  - `blog-tools_slugify`, `blog-tools_blog_stats`, `blog-tools_get_stock_price`: from the local MCP server.
  - GitHub tools (`github_*`): only when a token is configured, read-only, restricted to the context, repos, issues and pull_requests toolsets.
- FR-5: MCP tool names are prefixed with the server name. A failing MCP server is skipped and does not stop the app.

### 5.3 Human approval
- FR-6: Tools in the safe list (`calCulator`, `search_documents`, `blog-tools_slugify`, `blog-tools_blog_stats`) run without approval.
- FR-7: Every other tool call pauses the run. The user can approve or reject.
- FR-8: The pause is persisted. After a page reload or a server restart, the pending request can still be fetched and decided.
- FR-9: While a thread is paused, new messages on it are refused with a clear error. Resuming a thread that isn't paused is also an error.
- FR-10: When the user rejects, every tool call in that step gets a result message. The calls that were not themselves declined are marked as not run. The agent then answers without them.
- FR-11: Newly added tools require approval by default.

### 5.4 Knowledge base (RAG)
- FR-12: `npm run ingest` embeds `docs/*.md` and `docs/*.txt`, or the files given as arguments.
- FR-13: Files are split into chunks of about 1000 characters with 150 overlap.
- FR-14: Unchanged files (same SHA-256) are skipped with no embedding calls. Changed files replace their old chunks.
- FR-15: The system prompt lists the currently ingested sources. For topic questions the agent must call `search_documents` first and cite the source.
- FR-16: Because `docs/` is ingested, this specification is itself searchable by the agent.

### 5.5 Memory
- FR-17: Short-term memory is the conversation history per `threadId`.
- FR-18: Long-term memory is a set of facts per `userId`, shared across threads. Each fact has a category and content. The categories are identity, preference, habit, ongoing_project, long_term_goal and professional_background.
- FR-19: After each final answer (not after tool calls), an extractor model reads the latest message and the existing memories. It saves only new, stable, user-specific facts. It never saves passwords, tokens, or financial account numbers.
- FR-20: Stored memories are injected into the system prompt on every agent call. Questions about the user are answered only from memory, not from the knowledge base.
- FR-21: Memories can be listed per user over the API.

## 6. API

Base path `/api/chat`. Streaming endpoints respond with `text/event-stream`.

| Method and path | Body or params | Result |
|---|---|---|
| `POST /` | `{ message, threadId?, userId? }` | SSE stream |
| `POST /resume` | `{ threadId, action: "approve" \| "reject", userId? }` | SSE stream. 400 if the body is invalid |
| `GET /pending/:threadId` | none | `{ approval: {type:"tool_approval", calls:[{id,name,args}]} \| null }` |
| `GET /memories/:userId` | none | `{ memories: [{id, category, content, createdAt}] }` |

SSE events, each sent as `data: <json>`:
- `{"token":"..."}`: a piece of the reply.
- `{"approval":{...}}`: the run paused and needs a decision. Sent last.
- `{"done":true}`: the stream is finished.
- `{"error":"..."}`: a failure. The HTTP status is already 200 because headers were flushed. Only messages marked safe are shown, otherwise a generic message is sent.

The static chat UI is served at `/`.

## 7. Agent design

```
START → agent ──tool call?──yes──► humanApproval ──safe / approved──► tools ──► agent
                │                        └─ rejected ──► agent
                └─no──► remember ──► END
```

- `agent` builds a system prompt (user memories plus the knowledge-base source list) and calls Gemini with the tools bound. The system prompt is not saved in state.
- `humanApproval` uses `interrupt()` and resumes with a `Command`. Because the node re-runs from the top on resume, it must not have side effects before `interrupt()`.
- `remember` runs the extractor with structured output and writes to the long-term store.
- Only tokens from the `agent` node are streamed to the client. The extractor's output is not.

## 8. Data stores

All are SQLite files in the project root. They are gitignored runtime state.

| File | Owner | Contents |
|---|---|---|
| `checkpoints.db` | LangGraph `SqliteSaver` | Per-thread conversation state and pending interrupts |
| `memory.db` | `SqliteStore` (custom `BaseStore`, only `batch()` implemented) | Table `store(namespace, key, value JSON, created_at, updated_at)`. Namespace is `["memories", userId]` |
| `rag.db` | `vectorStore.js` | `documents` (source, content_hash), `chunks`, and `vec_chunks` (vec0, float[768], cosine distance) |

## 9. Non-functional requirements

- **Resilience:** a failed Gemini stream must not crash the process (a global `unhandledRejection` handler logs it). The request gets an SSE error event.
- **Safety:** GitHub access is read-only and limited to selected toolsets, because the UI has no login.
- **Persistence:** conversations, pending approvals, memories and the knowledge base survive restarts.
- **Observability:** optional LangSmith tracing. Runs are grouped by thread.

## 10. Known limitations and open items

- No authentication. Any caller can read any user's memories or use any `threadId`.
- Long-term memory is returned in full (up to 50 facts per prompt) and has no semantic search, ranking, or deletion API.
- `memoryStore.js` and `vectorStore.js` import `better-sqlite3`, which is not listed in `package.json`.
- `database.js`, `conditionalWorkFlow.js`, `iterativeWorkFlow.js` and `rag.js` are experiments and are not part of the served app.
- The non-streaming `generateResponse` path exists in the controller and service but is not routed.
- No automated tests or linting.
