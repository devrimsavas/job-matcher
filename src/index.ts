import 'dotenv/config';
import { createServer } from './server.js';
import { initCache } from './cache.js';
import { initStore } from './store.js';

const port = Number(process.env.PORT ?? 3000);

async function main() {
  initStore();
  await initCache();
  const app = createServer();
  app.listen(port, () => console.log(`job-matcher listening on http://localhost:${port}`));
}

main();
