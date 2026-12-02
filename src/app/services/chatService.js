import {ProcessUserMessage,streamUserMessage} from "./llmService.js";

class chatService {
        async generateResponse(userMessage, threadId) {
            return await ProcessUserMessage(userMessage, threadId);
        }
        // not async: return the async generator itself so callers can `for await` over it
        streamResponse(userMessage, threadId) {
            return streamUserMessage(userMessage, threadId);
        }

}


export default new chatService();