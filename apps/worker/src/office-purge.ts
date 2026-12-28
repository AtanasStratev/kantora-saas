import { officesToPurge, purgeOfficeStep } from '@kantora/db';
import type { Pool } from 'pg';
import { errorCode } from './audit-check';
import type { Log } from './log';

/**
 * Deletes the offices whose term is over (ADR-0068), company by company, each in its own
 * transaction: a stop in the middle continues the next night. One office never stops the others.
 */
export async function runOfficePurge(
  pool: Pool,
  log: Log,
  signal?: AbortSignal,
): Promise<{ purged: number }> {
  let purged = 0;
  let failed = 0;
  for (const officeId of await officesToPurge(pool)) {
    try {
      do signal?.throwIfAborted();
      while (!(await purgeOfficeStep(pool, officeId)));
      purged++;
      // Outside the database too: after a restore from an older copy the office is deleted again.
      log('info', 'office.purged', { officeId });
    } catch (e) {
      signal?.throwIfAborted();
      failed++;
      log('error', 'office.purge.failed', { officeId, code: errorCode(e) });
    }
  }
  if (failed) throw new Error(`${failed} offices could not be deleted`);
  return { purged };
}
