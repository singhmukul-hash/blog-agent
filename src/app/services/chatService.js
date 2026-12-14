import { ProcessUserMessage, streamUserMessage, resumeUserMessage, getPendingApproval, getUserMemories } from "./llmService.js";

class chatService {
        async generateResponse(userMessage, threadId, userId) {
            return await ProcessUserMessage(userMessage, threadId, userId);
        }
        // not async: return the async generator itself so callers can `for await` over it
        streamResponse(userMessage, threadId, userId) {
            return streamUserMessage(userMessage, threadId, userId);
        }
        // continue a run that paused for approval; action = "approve" | "reject"
        resumeResponse(threadId, action, userId) {
            return resumeUserMessage(threadId, action, userId);
        }
        async getPendingApproval(threadId) {
            return await getPendingApproval(threadId);
        }
        async getMemories(userId) {
            return await getUserMemories(userId);
        }
}


export default new chatService();
