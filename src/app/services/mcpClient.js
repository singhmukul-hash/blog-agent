/*
  The MCP CLIENT side.

  MultiServerMCPClient connects to one or more MCP servers, asks each for its tool list,
  and converts every MCP tool into a normal LangChain tool. To LangGraph they then look
  exactly like the calculator or Tavily: bindTools() + ToolNode work unchanged.

  Two kinds of connection (transport):
    stdio: the client STARTS the server as a child process (our blog-tools server)
    http : the client CONNECTS to a server already running somewhere (GitHub's hosted server)
*/
import { MultiServerMCPClient } from "@langchain/mcp-adapters";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

const mcpServers = {
    // Our own server (src/mcp/blogToolsServer.js), started with `node <file>`
    "blog-tools": {
        transport: "stdio",
        command: process.execPath,                           // the same node binary running this app
        args: [path.resolve(here, "../../mcp/blogToolsServer.js")],
    },
};

// GitHub's official remote MCP server. Only added when a token is configured.
if (process.env.GITHUB_PERSONAL_ACCESS_TOKEN) {
    mcpServers.github = {
        transport: "http",
        url: "https://api.githubcopilot.com/mcp/",
        headers: {
            Authorization: `Bearer ${process.env.GITHUB_PERSONAL_ACCESS_TOKEN}`,
            // READ-ONLY: the chat UI has no login, so anyone who can open it could otherwise
            // make the bot create issues, push files, etc. on your account.
            "X-MCP-Readonly": "true",
            // Only these tool groups. All of them = dozens of tools = more tokens per request
            // and a more confused LLM. Options: context, repos, issues, pull_requests, actions...
            "X-MCP-Toolsets": "context,repos,issues,pull_requests",
        },
    };
} else {
    // console.warn("[mcp] GITHUB_PERSONAL_ACCESS_TOKEN not set: GitHub tools disabled");
}

export const mcpClient = new MultiServerMCPClient({
    mcpServers,
    // tool names become "github_list_issues", "blog-tools_slugify", ...: avoids clashes between servers
    prefixToolNameWithServerName: true,
    // if one server fails to connect, skip it instead of crashing the whole app
    onConnectionError: "ignore",
});

// Connects to every server and returns their tools as LangChain tools
export async function getMcpTools() {
    const tools = await mcpClient.getTools();
    console.log(`[mcp] loaded ${tools.length} tools:`, tools.map(t => t.name).join(", "));
    return tools;
}
