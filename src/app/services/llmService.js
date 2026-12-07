    
import "dotenv/config";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { StateGraph, MessagesAnnotation, START, END, Annotation, interrupt, Command } from "@langchain/langgraph";
import { HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ToolNode, toolsCondition } from "@langchain/langgraph/prebuilt";
import { tool } from "@langchain/core/tools";
import { TavilySearch } from "@langchain/tavily";
import { getMcpTools } from "./mcpClient.js";
import { searchDocuments, listSources } from "./vectorStore.js";

// SQLite file at the project root (blog-agent/checkpoints.db), no matter which folder
// the server is started from. Created automatically on first run.
const dbPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../checkpoints.db");
const checkpointer = SqliteSaver.fromConnString(dbPath);

const chatState = Annotation.Root({
    ...MessagesAnnotation.spec,
    // userId: Annotation(),
})

/* 

 type of tools 
 prebuilt  and custom tool 
 
 */

import { z } from "zod";

const calCulator = tool(
    async ({ first_num, second_num, operator }) => {
        // Your custom logic (API call, DB lookup, etc.)
        let result;
        switch (operator) {
            case "add":
                result = first_num + second_num;
                break;
            case "subtract":
                result = first_num - second_num;
                break;
            case "multiply":
                result = first_num * second_num;
                break;
            case "divide":
                // x / 0 is Infinity, which JSON.stringify turns into null; return a clear error instead
                if (second_num === 0) return "Error: cannot divide by zero";
                result = first_num / second_num;
                break;
            default:
                throw new Error("Invalid operator");
        }
        return JSON.stringify({ first_num, second_num, operator, result });
    },
    {
        name: "calCulator",
        description: "Perform arithmetic operations on two numbers. Supported operations: add, subtract, multiply, divide.it takes two numbers and an operator as input and returns the result of the operation. and in parameters you have to pass first_num, second_num and operator",
        schema: z.object({
            first_num: z.number().describe("The first number"),
            second_num: z.number().describe("The second number"),
            operator: z.enum(["add", "subtract", "multiply", "divide"]).describe("The arithmetic operator"),
        }),
    }
);
// const getStockPrice = tool({
//     async ({ symbol }) => {
//         // Your custom logic (API call, DB lookup, etc.)
//         const price = await fetchStockPrice(symbol); // Assume this function fetches the stock price
//         return JSON.stringify({ symbol, price });
//     },
//     {
//         name: "getStockPrice",
//         description: "Fetch the current stock price for a given symbol.",
//         schema: z.object({
//             symbol: z.string().describe("The stock symbol to fetch the price for"),
//         }),
//     }
// })TavilySearch

// Web search via Tavily's API (reads TAVILY_API_KEY from .env automatically).
// Replaced DuckDuckGo, which scrapes the site and was being blocked on every request.
const searchTool = new TavilySearch({
    maxResults: 3,         // fewer results = fewer tokens sent to Gemini
    topic: "general",      // or "news" for recent events, "finance" for markets
});
// Tools from MCP servers (our blog-tools server + GitHub). Top-level await works in ES modules:
// the server waits here until the MCP connections are ready.
const mcpTools = await getMcpTools();

// RAG tool: semantic search over the documents ingested from docs/ (see vectorStore.js)
const searchDocsTool = tool(
    async ({ query }) => {
        const results = await searchDocuments(query, 4);
        if (results.length === 0) return "No documents have been ingested yet.";
        // Vector search ALWAYS returns the k closest chunks, even if none are relevant,
        // so tell the LLM to judge relevance itself instead of trusting every result.
        return "Use only the excerpts that actually answer the question; ignore unrelated ones. " +
            "Cite the source when you use one.\n\n" +
            results.map(r => `[${r.source}] (distance ${r.distance.toFixed(2)})\n${r.content}`).join("\n\n---\n\n");
    },
    {
        name: "search_documents",
        // Kept general on purpose: WHAT is in the knowledge base is listed in the system prompt,
        // which is rebuilt on every call, so this never goes stale when new files are ingested.
        description: "Search the user's personal knowledge base (their own notes and documents) by meaning. " +
            "Returns the most relevant excerpts with their source.",
        schema: z.object({
            query: z.string().describe("What to look for, phrased as a question or topic"),
        }),
    }
);
// const tools = [searchTool, calCulator, ...mcpTools];
const tools = [calCulator, searchDocsTool, ...mcpTools];
const toolNode = new ToolNode(tools);


/* 

import { StateSchema, MessagesValue } from "@langchain/langgraph";
import { z } from "zod";

const chatState = new StateSchema({
  messages: MessagesValue, // Built-in messages array + smart reducer
  userId: z.string().optional(), // Extra fields use standard Zod types
});

*/
const llm = new ChatGoogleGenerativeAI({
    apiKey: process.env.GEMINI_API_KEY,
    model: 'gemini-2.5-flash',
    temperature: 0.7
});
const llmWithTools = llm.bindTools(tools);

// System prompt: tells the LLM WHEN to use the knowledge base. Without it, Gemini answers
// topics it already knows (like Kafka) from its own training and never searches the user's notes.
// Rebuilt on every call from listSources() (a quick SQL query, no API cost), so it always lists
// what's currently ingested.
function buildSystemPrompt() {
    const sources = listSources().map((s) => s.source);
    const kb = sources.length
        ? `The user's knowledge base currently contains: ${sources.join(", ")}.`
        : "The user's knowledge base is currently empty.";
    return [
        "You are a helpful assistant for a blog author.",
        kb,
        "For any question about a topic the knowledge base might cover (technical concepts, the user's notes, " +
        "this project), ALWAYS call search_documents first, even if you already know the answer, and base " +
        "your answer on the excerpts it returns. Cite the source, e.g. (source: kafka).",
        "If the excerpts don't cover the question, say so clearly, then you may add general knowledge, " +
        "labelled as such.",
        "Don't search for small talk or arithmetic; use the calculator for maths.",
    ].join("\n");
}

export async function callGemini(state) {
    // The system message is added for this call only; it isn't saved in the conversation state
    // (only `response` is returned), so it doesn't pile up in checkpoints.db.
    const response = await llmWithTools.invoke([new SystemMessage(buildSystemPrompt()), ...state.messages]);
    // const response = await llm.invoke(state.messages);
    return { messages: [response] };
}

/* ---------- HUMAN-IN-THE-LOOP: approve tool calls ----------
  Tools that only read local data run freely. Every OTHER tool (external APIs, GitHub, any MCP tool
  added later) needs a human OK first. A safe-list (default: ask) is safer than a danger-list
  (default: run): a newly added tool can't slip through unreviewed.
*/
const SAFE_TOOLS = new Set(["calCulator", "search_documents", "blog-tools_slugify", "blog-tools_blog_stats"]);
const needsApproval = (toolName) => !SAFE_TOOLS.has(toolName);

/*
  Runs after the agent asks for tools, before they execute.
  - Nothing risky → go straight to "tools" (no pause).
  - Otherwise interrupt(): the graph STOPS, the state is saved in checkpoints.db, and the UI shows
    an Approve / Reject card. POST /api/chat/resume continues with new Command({ resume: { action } }),
    and this node runs AGAIN from line 1, where interrupt() now returns { action }.
    Nothing before interrupt() has side effects, so re-running it is harmless.
  The node picks the next step itself by returning a Command({ goto }), so the graph needs
  { ends: [...] } on addNode to know where it can go.
*/
async function humanApproval(state) {
    const aiMessage = state.messages.at(-1);
    const risky = aiMessage.tool_calls.filter((call) => needsApproval(call.name));
    if (risky.length === 0) return new Command({ goto: "tools" });

    const decision = interrupt({
        type: "tool_approval",
        calls: risky.map(({ id, name, args }) => ({ id, name, args })),
    });

    if (decision?.action === "approve") return new Command({ goto: "tools" });
    if (decision?.action !== "reject") throw new Error(`Unknown approval action: ${decision?.action}`);

    // Rejected. Gemini requires a tool result for EVERY tool call, so answer each one with a
    // ToolMessage saying it wasn't run, then let the agent reply to the user without them.
    const declined = aiMessage.tool_calls.map((call) => new ToolMessage({
        tool_call_id: call.id,
        name: call.name,
        content: needsApproval(call.name)
            ? "The user declined to run this tool. Don't call it again for this request; tell the user it wasn't run and answer without it if you can."
            : "Not run: it was requested together with a tool the user declined.",
    }));
    return new Command({ goto: "agent", update: { messages: declined } });
}

// toolsCondition is a prebuilt router function: it returns "tools" if the LLM's last message has
// tool calls, otherwise END. The path map sends "tools" to humanApproval first.
//
//  START → agent ──tool call?──yes──► humanApproval ──approved / safe──► tools ──► agent
//                       │                   ├──risky──► ⏸ interrupt (wait for the human)
//                       │                   └──rejected──► agent (with "declined" tool results)
//                       └──no──► END
const graph = new StateGraph(chatState)
    .addNode("agent", callGemini)
    .addNode("humanApproval", humanApproval, { ends: ["tools", "agent"] })
    .addNode("tools", toolNode)
    .addEdge(START, "agent")
    .addConditionalEdges("agent", toolsCondition, { tools: "humanApproval", [END]: END })
    .addEdge("tools", "agent")   // send the tool result back to the LLM
    // checkpointer saves state per thread_id in SQLite, so past messages are reloaded
    // on each call and survive server restarts
    .compile({ checkpointer });

// The pending interrupt for a thread (the Approve / Reject request), or null if the graph isn't paused.
// The pause lives in checkpoints.db, so it's still there after a page reload or a server restart.
export async function getPendingApproval(threadId) {
    const snapshot = await graph.getState({ configurable: { thread_id: threadId } });
    return snapshot.tasks.flatMap((task) => task.interrupts ?? [])[0]?.value ?? null;
}

// An error whose message is safe to show the user (the controller sends it as the SSE error)
const userError = (message) => Object.assign(new Error(message), { userMessage: message });

// Non-streaming: waits for the full reply (not routed at the moment; the UI uses streaming)
export async function ProcessUserMessage(userMessage, threadId = "default") {
    if (await getPendingApproval(threadId)) throw userError("Approve or reject the pending tool call first.");
    const result = await graph.invoke(
        { messages: [new HumanMessage(userMessage)] },
        { configurable: { thread_id: threadId } }
    );
    if (result.__interrupt__?.length) return "(waiting for your approval to run a tool)";
    return result.messages.at(-1).text;
}

/*
  Runs the graph and yields events for the controller:
    { type: "token", text }        a piece of the agent's reply
    { type: "approval", approval } the graph paused and needs a human decision (sent last)
  `input` is either new messages or a Command({ resume }) to continue a paused run.
*/
async function* runGraph(input, threadId) {
    const stream = await graph.stream(input, {
        configurable: { thread_id: threadId }, // for the checkpointer (memory)
        streamMode: "messages",
        metadata: { thread_id: threadId },     // for LangSmith thread grouping
        runName: `chat-run-${threadId}`,       // camelCase, not run_name
        tags: ["chat"],                        // optional, handy for filtering
    });
    // a stream can only be read once, so there must be exactly one loop over it
    for await (const [chunk, metadata] of stream) {
        // only tokens from the "agent" node (not tool results etc.)
        if (metadata.langgraph_node === "agent" && chunk.text) {
            yield { type: "token", text: chunk.text };
        }
    }
    // The stream simply ENDS when the graph hits interrupt(); ask the checkpointer whether it paused
    const approval = await getPendingApproval(threadId);
    if (approval) yield { type: "approval", approval };
}

export async function* streamUserMessage(userMessage, threadId = "default") {
    // A paused thread has an AI message with unanswered tool calls; adding a new user message on top
    // would break the conversation (and Gemini rejects it), so the decision must come first.
    if (await getPendingApproval(threadId)) throw userError("Approve or reject the pending tool call first.");
    yield* runGraph({ messages: [new HumanMessage(userMessage)] }, threadId);
}

// Continue a paused run with the human's decision: action = "approve" | "reject"
export async function* resumeUserMessage(threadId, action) {
    if (!(await getPendingApproval(threadId))) throw userError("Nothing in this conversation is waiting for approval.");
    yield* runGraph(new Command({ resume: { action } }), threadId);
}


/* 
At End all state values gets erased ,
but in Persistance  you don't erase the state values  and you can store it in database or file , ram

MemorySaver it is a checkpointer that saves state in memory. It allows you to persist the state of a state graph across multiple invocations, so that you can maintain context and history in your application. When you use MemorySaver as a checkpointer, the state is stored in memory and will be lost when the application restarts. This is useful for short-lived applications or for testing purposes.


ToolNode , collection of tools that can be used by the agent to perform specific actions or tasks. Each tool is represented as a node in the state graph, and the agent can invoke these tools as needed to accomplish its goals. Tools can be anything from simple utility functions to complex APIs, and they can be combined in various ways to create powerful workflows.
ToolNode is prebuilt Node type that acts as a wrapper around a tool, allowing it to be used in a state graph. It provides a standard interface for invoking the tool and handling its output, making it easier to integrate tools into your state graph workflows.
ToolsConditionNode is a prebuilt Node type that allows you to define conditional logic in your state graph. It enables you to create branches in your workflow based on specific conditions or criteria, allowing for more complex and dynamic behavior. You ca n use ToolsConditionNode to evaluate inputs, make decisions, and route the flow of execution accordingly.it helps to decided which tool to go or to go to llm.


*/