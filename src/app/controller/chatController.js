import chatService from '../services/chatService.js';

export const chatController = {
  async getChat(req, res) {
    try {
      const { message, threadId } = req.body;
      // Logic to retrieve chat messages for the user
      const messages = await chatService.generateResponse(message, threadId);
      res.status(200).json(messages);
    } catch (error) {
      console.log(error);
      res.status(500).json({ error: 'Failed to retrieve chat messages' });
    }
  },
  async streamChat(req, res) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    try {
      const { message, threadId = 'default' } = req.body;
      for await (const token of chatService.streamResponse(message, threadId)) {
        res.write(`data: ${JSON.stringify({ token })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    } catch (error) {
      console.log(error);
      // headers were already sent by flushHeaders(), so we can't set a 500 status now;
      // report the error as an SSE event instead
      res.write(`data: ${JSON.stringify({ error: 'Failed to stream chat messages' })}\n\n`);
    } finally {
      res.end(); // close the response so the browser's reader gets done = true
    }
  }
}