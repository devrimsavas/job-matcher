import 'dotenv/config';
import { createServer } from './server.js';
import { initCache } from './cache.js';
import { initStore } from './store.js';
import { runAlertsAll } from './alerts.js';

const port = Number(process.env.PORT ?? 3000);

async function main() {
  initStore();
  await initCache();
  const app = createServer();
  app.listen(port, () => console.log(`job-matcher listening on http://localhost:${port}`));

  // Periodic job-alert check (needs the server to stay running).
  const mins = Number(process.env.ALERT_INTERVAL_MINUTES) || 360;
  setInterval(() => {
    runAlertsAll().catch((e) => console.error('[alerts]', (e as Error).message));
  }, mins * 60 * 1000);
}

main();
