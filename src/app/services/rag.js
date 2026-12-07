import "dotenv/config";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { StateGraph, START, END, Annotation, interrupt, Command, MemorySaver } from "@langchain/langgraph";
import path from "node:path";
import fs from "node:fs";
import readline from "node:readline/promises";
import { addDocument, searchDocuments } from "./vectorStore.js";
import { z } from "zod";

const MAX_REWRITES = 2;
const llm = new ChatGoogleGenerativeAI({
    apiKey: process.env.GEMINI_API_KEY,
    model: 'gemini-2.5-flash',
    temperature: 0.7
})
// Grading is a yes/no judgement: temperature 0 makes it consistent instead of creative
const judge = new ChatGoogleGenerativeAI({
    apiKey: process.env.GEMINI_API_KEY,
    model: 'gemini-2.5-flash',
    temperature: 0
})

const RagState = Annotation.Root({
    question: Annotation(),
    searchQuery: Annotation(),
    documents: Annotation(),
    answer: Annotation(),
    rewrites: Annotation(),
    // userId: Annotation(),
});


const indexFile = async (filePath) => {
    const text = fs.readFileSync(filePath, "utf8");
    const source = path.basename(filePath);          // "kafka", stored in the source column

    // addDocument hashes the text: unchanged file → skipped (no embedding calls),
    // edited file → re-embedded, so the store never goes stale
    const { status, chunks } = await addDocument(source, text);
    console.log(`[index] ${source}: ${status} (${chunks} chunks)`);
};
// absolute path: starts with "/", and the file has no extension
await indexFile("/home/mukul-singh/Desktop/kafka");


const strucuredFormat = z.object({ relevant: z.boolean().describe("true if the chunk helps answer the question") });
const structuredModel = judge.withStructuredOutput(strucuredFormat);

const gradeDocuments = async (state) => {
    const graded = await Promise.all(
        state.documents.map(async (doc) => {
            const { relevant } = await structuredModel.invoke(
                `Question: ${state.question}\n\nChunk:\n${doc.content}\n\nIs this chunk relevant to the question?`
            );
            return relevant ? doc : null;
        })
    );
    const documents = graded.filter((d) => d !== null);
    console.log(`[grade] ${documents.length}/${state.documents.length} chunks relevant`);
    return { documents };
};

async function retrieve(state) {
    const query = state.searchQuery ?? state.question;
    const documents = await searchDocuments(query);
    console.log(`[retrieve] "${query}" → ${documents.length} chunks`);
    return { documents, searchQuery: query };
}

async function reWriteQuery(state) {
    const res = await llm.invoke(
        `Rewrite this question as a short search query that would match technical notes about software tools like Kafka. ` +
        `Return only the query.\n\nQuestion: ${state.question}\nPrevious query: ${state.searchQuery}`
    );
    const searchQuery = String(res.content).trim();
    console.log(`[rewrite] → "${searchQuery}"`);
    return { searchQuery, rewrites: state.rewrites + 1 };
}

async function generateAnswer(state) {
    // (no empty check needed: decideNext only routes here when there are relevant documents)
    const context = state.documents.map((d, i) => `Chunk ${i + 1}:\n${d.content}`).join("\n\n");
    const res = await llm.invoke(
        `Use the following chunks of technical notes to answer the question. ` +
        `If the answer is not contained within the text below, say "I don't know."\n\n` +
        `Question: ${state.question}\n\n${context}`
    );
    const answer = String(res.content).trim();
    console.log(`[answer] → "${answer}"`);
    return { answer };
}

async function decideNext(state) {
    if (state.documents.length > 0) return "generateAnswer";
    return state.rewrites < MAX_REWRITES ? "rewriteQuery" : "askClarification";
}

/*
  HITL #1: no useful chunks even after rewriting, so ask the user to clarify.
  interrupt() PAUSES the graph here (state is saved by the checkpointer) and invoke() returns
  with result.__interrupt__. When resumed with new Command({ resume: "..." }), this node runs
  AGAIN from its first line, and this time interrupt() returns the resume value (a string).
  So never put side effects (DB writes, LLM calls) before interrupt(): they would run twice.
*/
const askClarification = async (state) => {
    const clarified = interrupt({
        type: "clarification",
        message: `I couldn't find any useful information to answer "${state.question}". Could you clarify or rephrase it?`
    });
    return { question: clarified, searchQuery: clarified, rewrites: 0 };
}

/*
  HITL #2: a human reviews the draft before it is "sent".
  Resume value: { action: "approve" } | { action: "edit", text } | { action: "reject" }
*/
const humanReview = async (state) => {
    const decision = interrupt({
        type: "review",
        question: state.question,
        draft: state.answer,
        sources: state.documents.map((d) => d.source),
    });
    switch (decision.action) {
        case "approve": return {};
        case "edit": return { answer: decision.text };
        case "reject": return { answer: "A reviewer rejected the generated answer for this question." };
        default: throw new Error(`Unknown review action: ${decision.action}`);   // no silent "reject" on typos
    }
}

const graph = new StateGraph(RagState)
    .addNode("retrieve", retrieve)
    .addNode("gradeDocuments", gradeDocuments)
    .addNode("rewriteQuery", reWriteQuery)
    .addNode("generateAnswer", generateAnswer)
    .addNode("askClarification", askClarification)
    .addNode("humanReview", humanReview)
    .addEdge(START, "retrieve")
    .addEdge("retrieve", "gradeDocuments")
    .addConditionalEdges("gradeDocuments", decideNext, ["generateAnswer", "rewriteQuery", 'askClarification'])
    .addEdge("rewriteQuery", "retrieve")
    .addEdge("askClarification", "retrieve")
    .addEdge("generateAnswer", "humanReview")
    .addEdge("humanReview", END)
    .compile({ checkpointer: new MemorySaver() });


const initialState = {
    question: "How does Kafka make sure messages are not lost if a broker goes down?",
    searchQuery: null,
    documents: [],
    answer: null,
    rewrites: 0,
};
// A new thread per run. Resuming must use the SAME thread_id: that's how LangGraph finds the paused run.
// MemorySaver is fine for this script; a real app (reviewer answers in a later request) needs SqliteSaver.
const config = { configurable: { thread_id: `kafka-${Date.now()}` } };

// YOU are the human: the script stops and waits for you to type in the terminal.
// In the chatbot this would be the UI (buttons / a text box) instead of readline.
// Created on the first question, so the terminal is only read when the graph actually pauses.
// Lines are read through an async iterator, which buffers them (works when typing or piping input).
let rl, lines;
async function ask(prompt) {
    if (!rl) {
        rl = readline.createInterface({ input: process.stdin });
        lines = rl[Symbol.asyncIterator]();
    }
    process.stdout.write(prompt);
    const { value, done } = await lines.next();
    if (done) throw new Error("Input closed before the human answered");
    return value.trim();
}

async function askHuman(pending) {
    if (pending.type === "clarification") {
        console.log(`\n🤖 ${pending.message}`);
        return await ask("✍️  Your clarified question: ");   // a STRING: becomes the new question
    }
    if (pending.type === "review") {
        console.log(`\n📝 DRAFT ANSWER (not sent yet):\n${pending.draft}`);
        console.log(`📚 Sources: ${[...new Set(pending.sources)].join(", ")}`);
        while (true) {
            const choice = (await ask("👉 [a]pprove / [e]dit / [r]eject? ")).toLowerCase();
            if (choice === "a") return { action: "approve" };
            if (choice === "r") return { action: "reject" };
            if (choice === "e") return { action: "edit", text: await ask("✍️  Your corrected answer: ") };
            console.log("Please type a, e or r.");
        }
    }
    throw new Error(`Unknown interrupt type: ${pending.type}`);
}

let result = await graph.invoke(initialState, config);

// One run can pause several times (clarification, then review), so keep resuming until it finishes
while (result.__interrupt__?.length) {
    const pending = result.__interrupt__[0].value;

    // The graph is NOT running now. It's stopped, and its state is saved in the checkpointer:
    const snap = await graph.getState(config);
    console.log(`\n⏸️  PAUSED before node "${snap.next.join(", ")}" | state saved under thread "${config.configurable.thread_id}"`);
    console.log(`   (nothing is running; this could wait for days with a database checkpointer)`);

    const answer = await askHuman(pending);          // ⏳ waits here for YOU
    console.log(`▶️  resuming with: ${JSON.stringify(answer)}`);
    result = await graph.invoke(new Command({ resume: answer }), config);
}
rl?.close();
console.log(`\n✅ FINAL ANSWER:\n${result.answer}`);

/* 
 we got , embeddings stored in database
*/

/* 
 first get the docs from the source and 
 2 then split the docs into chunks and
 3 then get the embeddings and 
 4 then store the embeddings in the vector store

 and then use the vector store to get the relevant docs for the question and then use the relevant docs to get the answer from the llm 
 and then return the answer to the user




 in this now we will add HITL


*/

