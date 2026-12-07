import { ProcessUserMessage, streamUserMessage, resumeUserMessage, getPendingApproval } from "./llmService.js";

class chatService {
        async generateResponse(userMessage, threadId) {
            return await ProcessUserMessage(userMessage, threadId);
        }
        // not async: return the async generator itself so callers can `for await` over it
        streamResponse(userMessage, threadId) {
            return streamUserMessage(userMessage, threadId);
        }
        // continue a run that paused for approval; action = "approve" | "reject"
        resumeResponse(threadId, action) {
            return resumeUserMessage(threadId, action);
        }
        async getPendingApproval(threadId) {
            return await getPendingApproval(threadId);
        }
}


export default new chatService();
