import { existsSync } from 'node:fs';
import { errorCode } from './audit-check';
import { consoleLog } from './log';
import { startWorker } from './worker';

// Local development shares the repository-root .env; production gets real variables.
if (process.env.NODE_ENV !== 'production' && existsSync('../../.env')) {
  process.loadEnvFile('../../.env');
}
const url = process.env.WORKER_DATABASE_URL;
if (!url) throw new Error('WORKER_DATABASE_URL is not set.');

const worker = await startWorker({ url, log: consoleLog });
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    worker.stop().then(
      () => process.exit(0),
      (e: unknown) => {
        consoleLog('error', 'worker.stop', { code: errorCode(e) });
        process.exit(1);
      },
    );
  });
}
