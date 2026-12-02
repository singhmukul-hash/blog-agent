import express from 'express';
 const router = express.Router();
import { chatController } from '../app/controller/chatController.js';
router.post('/', chatController.streamChat);

export default router;