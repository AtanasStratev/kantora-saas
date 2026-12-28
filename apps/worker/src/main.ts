import { describeError } from '@kantora/domain';
import { existsSync } from 'node:fs';
import { errorCode } from './audit-check';
import { consoleLog } from './log';
import { startWorker } from './worker';

// Local development shares the repository-root .env; production gets real variables.
if (process.env.NODE_ENV !== 'production' && existsSync('../../.env')) {
  process.loadEnvFile('../../.env');
}
// Node.js prints the message of such an error, which may quote values of a row (ADR-0069).
for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(event, (e: unknown) => {
    consoleLog('error', 'worker.crashed', describeError(e));
    process.exit(1);
  });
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
