import chatService from '../services/chatService.js';

// Writes the graph's events to the browser as Server-Sent Events:
//   data: {"token":"..."}       a piece of the reply
//   data: {"approval":{...}}    the graph paused and needs Approve / Reject
//   data: {"done":true}         finished (or paused)
//   data: {"error":"..."}       something failed
async function pipeSSE(res, events) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  try {

    // console.log(events,'events');
    for await (const event of events) {
      // console.log(event,'event');
      if (event.type === 'token') res.write(`data: ${JSON.stringify({ token: event.text })}\n\n`);
      if (event.type === 'approval') res.write(`data: ${JSON.stringify({ approval: event.approval })}\n\n`);
    }
    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
  } catch (error) {
    console.log(error);
    // headers were already sent by flushHeaders(), so we can't set a 500 status now;
    // report the error as an SSE event instead (userMessage = an error that's safe to show)
    res.write(`data: ${JSON.stringify({ error: error.userMessage ?? 'Failed to stream chat messages' })}\n\n`);
  } finally {
    res.end(); // close the response so the browser's reader gets done = true
  }
}

export const chatController = {
  async getChat(req, res) {
    try {
      const { message, threadId, userId } = req.body;
      const messages = await chatService.generateResponse(message, threadId, userId);
      res.status(200).json(messages);
    } catch (error) {
      console.log(error);
      res.status(500).json({ error: error.userMessage ?? 'Failed to retrieve chat messages' });
    }
  },

  // POST /api/chat  { message, threadId, userId }
  // threadId = which conversation (short-term memory), userId = who is talking (long-term memory)
  async streamChat(req, res) {
    const { message, threadId = 'default', userId = 'default-user' } = req.body;
    await pipeSSE(res, chatService.streamResponse(message, threadId, userId));
  },

  // POST /api/chat/resume  { threadId, action: "approve" | "reject", userId }
  async resumeChat(req, res) {
    const { threadId, action, userId = 'default-user' } = req.body;
    if (!threadId || !['approve', 'reject'].includes(action)) {
      return res.status(400).json({ error: 'Send { threadId, action: "approve" | "reject" }' });
    }
    await pipeSSE(res, chatService.resumeResponse(threadId, action, userId));
  },

  // GET /api/chat/memories/:userId → what the bot remembers about this user
  async getMemories(req, res) {
    try {
      res.json({ memories: await chatService.getMemories(req.params.userId) });
    } catch (error) {
      console.log(error);
      res.status(500).json({ error: 'Failed to read memories' });
    }
  },

  // GET /api/chat/pending/:threadId → { approval: {...} | null }
  // lets the UI show the Approve / Reject card again after a reload
  async getPending(req, res) {
    try {
      res.json({ approval: await chatService.getPendingApproval(req.params.threadId) });
    } catch (error) {
      console.log(error);
      res.status(500).json({ error: 'Failed to read the conversation state' });
    }
  },
}
