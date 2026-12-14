
import express from 'express';
import router from './routes/index.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// When a Gemini stream breaks partway (rate limit, overload), the Gemini SDK rejects an internal
// promise that nobody awaits. Node treats unhandled rejections as fatal, so without this one failed
// request would crash the whole server. The request itself still gets an SSE error event.
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err?.message ?? err);
});

const app = express();
const port = process.env.PORT || 8088;
app.use(express.json());
// serves public/index.html (the chat UI) at http://localhost:8088/
app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public')));
app.use('/api/chat', router);

app.listen(port, () => {
  console.log(`Server is running at http://localhost:${port}`);
});