import express from 'express';
 const router = express.Router();
import { chatController } from '../app/controller/chatController.js';
router.post('/', chatController.streamChat);
router.post('/resume', chatController.resumeChat);            // human-in-the-loop decision
router.get('/pending/:threadId', chatController.getPending);   // is this conversation paused?
router.get('/memories/:userId', chatController.getMemories);   // long-term memory for a user

export default router;
