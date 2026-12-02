
import "dotenv/config";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { StateGraph, MessagesAnnotation, START, END, Annotation } from "@langchain/langgraph";
import { HumanMessage } from "@langchain/core/messages";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";

// SQLite file at the project root (blog-agent/checkpoints.db), no matter which folder
// the server is started from. Created automatically on first run.
const dbPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../checkpoints.db");
const checkpointer = SqliteSaver.fromConnString(dbPath);

const chatState = Annotation.Root({
    ...MessagesAnnotation.spec,
    // userId: Annotation(),
})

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

export async function callGemini(state) {
    const response = await llm.invoke(state.messages);
    return { messages: [response] };
}

const graph = new StateGraph(chatState)
    .addNode("agent", callGemini)
    .addEdge(START, "agent")
    .addEdge("agent", END)
    // checkpointer saves state per thread_id in SQLite, so past messages are reloaded
    // on each call and survive server restarts
    .compile({ checkpointer });

// Non-streaming: waits for the full reply (used by POST /api/chat)
export async function ProcessUserMessage(userMessage, threadId = "default") {
    const result = await graph.invoke(
        { messages: [new HumanMessage(userMessage)] },
        { configurable: { thread_id: threadId } }
    );
    return result.messages.at(-1).text;
}

export async function* streamUserMessage(userMessage, threadId = "default") {
    const stream = await graph.stream(
        { messages: [new HumanMessage(userMessage)] },
        { configurable: { thread_id: threadId }, streamMode: "messages" }
    );

    for await (const [chunk, metadata] of stream) {
        // only tokens from the "agent" node (matters once you add more nodes)
        if (metadata.langgraph_node === "agent" && chunk.text) {
            yield chunk.text;
        }
    }
}


/* 
At End all state values gets erased ,
but in Persistance  you don't erase the state values  and you can store it in database or file , ram

MemorySaver it is a checkpointer that saves state in memory. It allows you to persist the state of a state graph across multiple invocations, so that you can maintain context and history in your application. When you use MemorySaver as a checkpointer, the state is stored in memory and will be lost when the application restarts. This is useful for short-lived applications or for testing purposes.


*/