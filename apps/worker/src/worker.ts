import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { auditCheckOverdue, errorCode, runAuditCheck } from './audit-check';
import type { Log } from './log';
import { runOfficePurge } from './office-purge';

/**
 * The background process (ADR-0006, ADR-0067): a queue in the same PostgreSQL, in the schema
 * `pgboss`, which the library creates and upgrades by itself.
 */
export async function startWorker(opts: {
  url: string;
  log: Log;
  /** Another name keeps a test apart from a worker that is running. */
  auditQueue?: string;
  purgeQueue?: string;
}): Promise<{ boss: PgBoss; stop: () => Promise<void> }> {
  const { url, log, auditQueue = 'audit-chain-check', purgeQueue = 'office-purge' } = opts;
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  pool.on('error', (e) => log('error', 'db.connection', { code: errorCode(e) }));
  const role = await pool.query<{ unsafe: boolean }>(
    'SELECT rolsuper OR rolbypassrls AS unsafe FROM pg_roles WHERE rolname = current_user',
  );
  if (role.rows[0]?.unsafe !== false) {
    await pool.end();
    throw new Error('WORKER_DATABASE_URL must use a role without BYPASSRLS.');
  }
  const boss = new PgBoss({ connectionString: url, schema: 'pgboss', createSchema: false, max: 3 });
  boss.on('error', (e) => log('error', 'queue.error', { code: errorCode(e) }));
  await boss.start();

  await boss.createQueue(auditQueue, {
    retryLimit: 3,
    retryDelay: 300,
    retryBackoff: true,
    expireInSeconds: 4 * 60 * 60,
  });
  await boss.work(auditQueue, async ([job]) => runAuditCheck(pool, log, job?.signal));
  // After midnight and before the working day, in Bulgarian time.
  await boss.schedule(auditQueue, '30 2 * * *', null, { tz: 'Europe/Sofia' });
  if (await auditCheckOverdue(pool)) {
    await boss.send(auditQueue, null, { singletonKey: 'catch-up', singletonSeconds: 3600 });
  }
  // Offices whose 90 days are over (ADR-0068). A day missed is made up for the next night.
  await boss.createQueue(purgeQueue, {
    retryLimit: 3,
    retryDelay: 600,
    retryBackoff: true,
    expireInSeconds: 4 * 60 * 60,
  });
  await boss.work(purgeQueue, async ([job]) => runOfficePurge(pool, log, job?.signal));
  await boss.schedule(purgeQueue, '30 3 * * *', null, { tz: 'Europe/Sofia' });
  log('info', 'worker.started');

  return {
    boss,
    stop: async () => {
      await boss.stop({ graceful: true, timeout: 20_000 });
      await pool.end();
      log('info', 'worker.stopped');
    },
  };
}
