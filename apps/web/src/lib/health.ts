import 'server-only';
import type { Pool } from 'pg';
import { authPool } from './auth';
import { appPool } from './db';
import { logError } from './server-log';

const LIMIT_MS = 3000;
const KEEP_MS = 3000;
let last: { at: number; result: Promise<boolean> } | null = null;

async function answers(name: string, pool: Pool): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      pool.query('SELECT 1'),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Object.assign(new Error('timeout'), { code: 'HEALTH_TIMEOUT' })),
          LIMIT_MS,
        );
      }),
    ]);
    return true;
  } catch (err) {
    logError('health.failed', err, { pool: name });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** One check at a time, kept for a few seconds: the address is public. */
export function checkHealth(): Promise<boolean> {
  if (!last || Date.now() - last.at > KEEP_MS) {
    last = {
      at: Date.now(),
      result: Promise.all([answers('app', appPool), answers('auth', authPool)]).then((r) =>
        r.every(Boolean),
      ),
    };
  }
  return last.result;
}
