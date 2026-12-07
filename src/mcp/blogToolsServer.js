/*
  A minimal MCP SERVER.

  An MCP server is a separate program that offers tools (and optionally resources/prompts)
  to any MCP client: our chatbot, Claude Desktop, VS Code, Cursor... Write the tools once,
  use them from any of those apps.

  Transport: stdio. The client starts this file as a child process and they talk JSON-RPC
  over stdin/stdout. So in this file:
    ⚠️  NEVER use console.log: stdout is the protocol channel, and stray text breaks it.
    ✅  Use console.error for logs (goes to stderr, which is safe).

  Run on its own to inspect it:  npx @modelcontextprotocol/inspector node src/mcp/blogToolsServer.js
*/
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { TavilySearch } from "@langchain/tavily";
import "dotenv/config";
const tavily = new TavilySearch({
    maxResults: 1,
    topic: "finance",       // must be "general" | "news" | "finance"
    includeAnswer: true,    // Tavily adds a short summary answer, so less parsing for you
});
async function fetchStockPrice(symbol) {
    const res = await tavily.invoke({
        query: `${symbol} stock price today`,
    });

    // the tool may return an object or a JSON string, depending on version
    const data = typeof res === "string" ? JSON.parse(res) : res;
    if (data.error) throw new Error(data.error);

    return {
        answer: data.answer ?? null,          // e.g. "AAPL is trading at $..."
        source: data.results?.[0]?.url ?? null,
        snippet: data.results?.[0]?.content ?? null,
    };
}


// 1. Create the server: a name and a version, shown to clients when they connect
const server = new McpServer({ name: "blog-tools", version: "1.0.0" });

// 2. Register tools: registerTool(name, { description, inputSchema }, handler)
//    - inputSchema is a plain object of zod fields (not z.object(...))
//    - the handler returns { content: [{ type: "text", text }] }
server.registerTool(
    "blog_stats",
    {
        title: "Blog post stats",
        description: "Count words and estimate reading time for a piece of blog text.",
        inputSchema: {
            text: z.string().describe("The blog post text to analyse"),
            words_per_minute: z.number().optional().describe("Reading speed, default 200"),
        },
    },
    async ({ text, words_per_minute = 200 }) => {
        const words = text.trim().split(/\s+/).filter(Boolean).length;
        const minutes = Math.max(1, Math.ceil(words / words_per_minute));
        return {
            content: [{ type: "text", text: JSON.stringify({ words, reading_time_minutes: minutes }) }],
        };
    }
);

server.registerTool(
    "slugify",
    {
        title: "Make URL slug",
        description: "Turn a blog post title into a URL-friendly slug, e.g. 'Hello World!' -> 'hello-world'.",
        inputSchema: {
            title: z.string().describe("The blog post title"),
        },
    },
    async ({ title }) => {
        const slug = title
            .toLowerCase()
            .normalize("NFKD").replace(/[̀-ͯ]/g, "")   // strip accents
            .replace(/[^a-z0-9]+/g, "-")                          // non-alphanumerics -> dash
            .replace(/^-+|-+$/g, "");                             // trim dashes
        return { content: [{ type: "text", text: slug }] };
    }
);

server.registerTool(
    'get_stock_price',
    {
        title: 'Get Stock Price',
        description: 'Fetch the current stock price for a given symbol.',
        inputSchema: {
            symbol: z.string().describe('The stock symbol to fetch the price for'),
        },
    },
    async ({ symbol }) => {
        // Simulate fetching stock price (replace with real API call)
        const price = await fetchStockPrice(symbol);
        return { content: [{ type: 'text', text: JSON.stringify({ symbol, price }) }] };
    }
)

// 3. Connect a transport and start listening
const transport = new StdioServerTransport();
await server.connect(transport);
console.error("blog-tools MCP server running on stdio");   // stderr, not stdout!
