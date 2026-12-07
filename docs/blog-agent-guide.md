# Blog Agent – Project Guide

## Running the server

Start the server with `npm start`. It listens on port 8088 by default; set the `PORT`
environment variable to use another port. Always start it from the project folder,
because `dotenv` reads the `.env` file from the current working directory.

Required keys in `.env`: `GEMINI_API_KEY` for the chat model and embeddings, and
`TAVILY_API_KEY` for web search. `GITHUB_PERSONAL_ACCESS_TOKEN` is optional and turns on
the read-only GitHub MCP tools.

## Chat API

`POST /api/chat` takes a JSON body `{ "message": "...", "threadId": "..." }` and streams
the reply back as Server-Sent Events. Each event looks like `data: {"token":"..."}`, and the
stream ends with `data: {"done":true}`. Errors are sent as `data: {"error":"..."}` because the
HTTP headers have already been sent by then.

## Memory

Conversation memory is stored in `checkpoints.db` using LangGraph's SqliteSaver. Every
conversation is identified by its `threadId`, so the same threadId continues the same
conversation, even after a server restart. The chat UI generates a random threadId per
conversation and keeps a copy of the history in the browser's localStorage.

## Tools available to the agent

- `calCulator`: add, subtract, multiply and divide two numbers.
- `tavily_search`: web search through the Tavily API (free tier: about 1,000 searches a month).
- `blog-tools_slugify` and `blog-tools_blog_stats`: from the local blog-tools MCP server.
- `blog-tools_get_stock_price`: stock prices via Tavily's finance search.
- `search_documents`: semantic search over the documents in the `docs/` folder.

## Adding documents

Put Markdown or text files in the `docs/` folder and run `npm run ingest`. Each file is
split into chunks of about 1,000 characters, embedded with Gemini's `gemini-embedding-001`
model at 768 dimensions, and stored in `rag.db`. Re-running ingest replaces a document's
old chunks instead of duplicating them.

## Known issues

DuckDuckGo search was removed because DuckDuckGo blocked every automated request with
"DDG detected an anomaly". Tavily replaced it.
