import { StateGraph, START, END, MessagesAnnotation, Annotation, StateSchema } from "@langchain/langgraph";
import { HumanMessage } from "@langchain/core/messages";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { positive, z } from 'zod';
import "dotenv/config";
const llm = new ChatGoogleGenerativeAI({
    apiKey: process.env.GEMINI_API_KEY,
    model: 'gemini-2.5-flash',
    temperature: 0.7
});

const SentiMentSchema = z.object({
    sentiment: z.enum(["positive", "negative"]).describe("The Sentiment of the Review")

});
const diagnosisSchema = z.object({
    issue_type: z.enum(['Ux', 'Performance', 'Bug', 'Support', "other"]).describe('the category of issue mentioned in the review'),
    tone:z.enum(['angry','frustrated','disappointed','calm']).describe("The emotional tone expressed by the user"),
    urgency:z.enum(['low','medium','high']).describe("How urgent or critical the issue appears to be")
});

const structuredModel = llm.withStructuredOutput(SentiMentSchema);
const structuredModel2 = llm.withStructuredOutput(diagnosisSchema);



// const result = await structuredModel.invoke(prompt);
const ReviewState = new StateSchema({
    review: z.string(),
    sentiment: z.enum(["positive", "negative"]),
    diagnosis: z.object(),
    response: z.string()
});

const checkSentiment = async (state) => {
    if (state.sentiment == 'positive') {
        return 'positive_response';
    } else {
        return 'run_diagnosis';
    }
}
const findSentiment = async (state) => {
    const result = await structuredModel.invoke(state.review);
    return { sentiment: result.sentiment }
}

const positiveResponse = async (state) => {
    const prompt = `Write a warm thank you message to this review ${state.review}, also Kindly ask the user to leave feedback- on our website.`;
    const response = await llm.invoke(prompt);
    return { response: response.content }
}
const diagnosisResponse = async (state) => {
    const prompt = `diagnosis this negative review:\n\n ${state.review}`;
    const response = await structuredModel2.invoke(prompt);
    return { diagnosis: response }
}
const negativeResponse = async (state) => {
    const prompt = `You are a support Assitant , the user had a ${state.diagnosis.issue_type} issue , sounded ${state.diagnosis.tone} and marked urgency ${state.diagnosis.urgency}. Write an empathetic , helpful resolution message`;
    const response = await llm.invoke(prompt);
    return { response: response.content }
}
const graph = new StateGraph(ReviewState)
    .addNode("find_sentiment", findSentiment)
    .addNode('positive_response', positiveResponse)
    .addNode('negative_response', negativeResponse)
    .addNode('run_diagnosis', diagnosisResponse)
    .addEdge(START, "find_sentiment")
    .addConditionalEdges('find_sentiment',checkSentiment)
    .addEdge('positive_response',END)
    .addEdge('run_diagnosis','negative_response')
    .addEdge("negative_response", END)
    .compile();

const initialState = {
    review: "The product was really good "
}
const result = await graph.invoke(initialState);
console.log(result);



