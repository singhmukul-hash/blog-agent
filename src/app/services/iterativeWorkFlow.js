import { START, StateGraph, END, StateSchema } from "@langchain/langgraph";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { z } from 'zod';

import "dotenv/config";

/* 
    generate 
    evaluation 

End           optimization 
we need three generator  ,evaluator , 
*/

const evaluateSchema = z.object({

    evaluation: z.enum(['approved', 'needs_improvement']).describe('Final Evaluatic response '),
    feedback: z.string().describe('Feedback for the tweet')
})
const generator = new ChatGoogleGenerativeAI({

    apiKey: process.env.GEMINI_API_KEY,
    model: 'gemini-2.5-flash',
    temperature: 0.7
})

const optimizer = new ChatGoogleGenerativeAI({

    apiKey: process.env.GEMINI_API_KEY,
    model: 'gemini-2.5-flash',
    temperature: 0.7

})

const evaluator = new ChatGoogleGenerativeAI({

    apiKey: process.env.GEMINI_API_KEY,
    model: 'gemini-2.5-flash',
    temperature: 0.7

})

const evaluatorStructedModel = evaluator.withStructuredOutput(evaluateSchema);

const TweetState = new StateSchema({
    topic: z.string(),
    tweet: z.string().optional(),
    evaluation: z.enum(['approved', 'needs_improvement']).optional(),
    feedback: z.string().optional(),
    iteration: z.number(),
    max_iteration: z.number()
});

const GenerateTweet = async (state) => {
    const message = [
        new SystemMessage("You are a funny and clever Twitter/X influencer. "),
        new HumanMessage(`
            Write a short,original and hilarious tweet on topic ${state.topic}.
            Rules :
            -Do Not use Question answer format.
            -Max 280 Characters.
            -Use Observational humor ,irony, sarcasm or cultural references.
            -Think in meme logic,punchline, or relatable takes.
            -Use simple , day to day english 
            -This is version ${state.iteration + 1}.
            `)
    ];
    const result = await generator.invoke(message);
    return { tweet: result.content }
}

const evaluateTweet = async (state) => {
    const messages = [
        new SystemMessage("You are a ruthless, no-laugh-given Twitter critic. You evaluate tweets based on humor, originality, virality, and tweet format."),
        new HumanMessage(`
Evaluate the following tweet:

Tweet: ${state['tweet']}

Use the criteria below to evaluate the tweet:

1. Originality - Is this fresh, or have you seen it a hundred times before?
2. Humor - Did it genuinely make you smile, laugh, or chuckle?
3. Punchiness - Is it short, sharp, and scroll-stopping?
4. Virality Potential - Would people retweet or share it?
5. Format - Is it a well-formed tweet (not a setup-punchline joke, not a Q&A joke, and under 280 characters)?


Auto-reject if:
It's written in question-answer format (e.g., "Why did..." or "What happens when...")
It exceeds 280 characters
It reads like a traditional setup-punchline joke
Dont end with generic, throwaway, or deflating lines that weaken the humor (e.g., "Masterpieces of the auntie-uncle universe" or vague summaries)
### Respond ONLY in structured format:
evaluation: "approved" or "needs_improvement"
feedback: One paragraph explaining the strengths and weaknesses
`)
    ];
    const result = await evaluatorStructedModel.invoke(messages);
    return {
        evaluation: result.evaluation,
        feedback: result.feedback
    }
}

const optimizeTweet = async (state) => {

    const messages = [
        new SystemMessage("You punch up tweets for virality and humor based on given feedback."),
        new HumanMessage(`
            Improve the tweet based on this feedback:
            "${state.feedback}"
             Topic: "${state.topic}"
             Original Tweet:
             ${state.tweet}
             Re-write it as a short, viral-worthy tweet. Avoid Q&A style and stay under 280 characters.
        `),
    ];

    const result =  await optimizer.invoke(messages);
    
    const iterat=state.iteration+1;
    return {
        tweet: result.content,iteration:iterat  
    }

}



const route_evaluation = (state) => {
    if (state.evaluation === 'approved' || state.iteration >= state.max_iteration) {
        return 'approved';
    }
    return 'needs_improvement';
}



const graph = new StateGraph(TweetState)
    .addNode('generation', GenerateTweet)
    .addNode('optimize', optimizeTweet)
    .addNode('evaluate', evaluateTweet)
    .addEdge(START, 'generation')
    .addEdge('generation', 'evaluate')
    .addConditionalEdges('evaluate', route_evaluation, { approved: END, needs_improvement: 'optimize' })
    .addEdge('optimize', 'evaluate')
    .compile();

const initialState={
    topic: "Indian Railways",
    iteration:0,
    max_iteration:4
}
const result = await graph.invoke(initialState);
console.log(result);