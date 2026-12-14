# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm start` — runs `node src/index.js`, serving the chat UI and API on port 8088 (`PORT` overrides). Start it from the project root: `dotenv` reads `.env` from the current directory.
- `npm run ingest` — embeds `docs/*.md|txt` into the vector store (`rag.db`). `npm run ingest -- path/to/file` ingests specific files. Unchanged files are skipped by content hash.
- No test runner, linter, or build step is configured.
- `.env` keys: `GEMINI_API_KEY` (chat model and embeddings), `TAVILY_API_KEY` (web search), optional `GITHUB_PERSONAL_ACCESS_TOKEN` (enables read-only GitHub MCP tools), plus LangSmith tracing vars.

## Architecture

Express (ESM, `"type": "module"`) → LangGraph agent on Gemini (`gemini-2.5-flash`). Request path: `routes/index.js` → `controller/chatController.js` → `services/chatService.js` → `services/llmService.js`. `chatService` is a thin pass-through. All the logic lives in `llmService.js`.

**The live agent graph is in `src/app/services/llmService.js`:**
`START → agent → (tool call?) → humanApproval → tools → agent …`, and `agent → remember → END` when there are no tool calls.
- `humanApproval` auto-runs tools in the `SAFE_TOOLS` set. Any other tool call triggers `interrupt()`, which pauses the graph and saves state to the checkpointer. The UI then shows Approve/Reject, and `POST /api/chat/resume` continues the run with a `Command({ resume })`. On resume the node re-runs from the top, so nothing before `interrupt()` may have side effects. When you add a new tool, decide whether it belongs in `SAFE_TOOLS` (names are the prefixed MCP names, e.g. `blog-tools_slugify`).
- Two kinds of memory:
  - **Short-term:** the `SqliteSaver` checkpointer (`checkpoints.db`), keyed by `thread_id`.
  - **Long-term:** a `SqliteStore` (`memoryStore.js`, `memory.db`), keyed by `user_id` under the namespace `["memories", userId]`.
  - `rememberNode` extracts facts from the conversation with an LLM (`ExtractPrompt`), and `buildSystemPrompt` injects them back into the system prompt.
  - `SqliteStore` is a custom `BaseStore` that implements only `batch()`. It has no semantic search.
- Tools bound to the agent: a calculator, Tavily search, `search_documents` (RAG over `vectorStore.js`), and MCP tools.
- Streaming: `runGraph` yields `{type:'token'|'approval'}` events. `pipeSSE` in the controller turns them into SSE (`token`, `approval`, `done`, `error`). Headers are already flushed, so errors go out as SSE events rather than HTTP statuses. `index.js` installs an `unhandledRejection` handler because a broken Gemini stream would otherwise crash the process.

**MCP:** `mcpClient.js` uses `MultiServerMCPClient` with tool names prefixed by server name. The `blog-tools` server (`src/mcp/blogToolsServer.js`) is spawned over stdio. The GitHub remote server is added only when a token is set, and is forced read-only. Connection errors are ignored.

**RAG:** `vectorStore.js` uses sqlite-vec (`rag.db`). `rag.js` is a standalone CLI-style self-correcting RAG graph (retrieve → grade → rewrite query, with human input). It is not wired into the server.

**Legacy / experiments:** `database.js` is an older, simpler chat graph. `conditionalWorkFlow.js` and `iterativeWorkFlow.js` are standalone LangGraph pattern demos. None of them is used by the routes. `docs/blog-agent-guide.md` is both project documentation and the sample content that gets ingested.

`public/index.html` is the single-file chat UI. It generates a random `threadId` and keeps history in localStorage.

## Gotchas

- `memoryStore.js` imports `better-sqlite3`, which is not listed in `package.json`. Check that it resolves in `node_modules` before relying on it.
- `*.db` files (checkpoints, memory, rag) are gitignored runtime state in the project root.
