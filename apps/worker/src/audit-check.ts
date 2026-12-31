import { auditChains, checkAuditChain } from '@kantora/db';
import type { Pool } from 'pg';
import type { Log } from './log';

/** A missed night (the process was down) is made up for at the next start. */
const OVERDUE_MS = 25 * 60 * 60 * 1000;

export async function auditCheckOverdue(pool: Pool, now = Date.now()): Promise<boolean> {
  const last = Math.max(0, ...(await auditChains(pool)).map((c) => c.checkedAt?.getTime() ?? 0));
  return now - last > OVERDUE_MS;
}

/**
 * Checks every chain, one after the other. A chain that does not match is a result, stored for
 * the owner and logged as an error; a check that could not run fails the job, which is tried
 * again. One office never stops the others.
 */
export async function runAuditCheck(
  pool: Pool,
  log: Log,
  signal?: AbortSignal,
): Promise<{ chains: number; rows: number; broken: number }> {
  const sum = { chains: 0, rows: 0, broken: 0 };
  let failed = 0;
  for (const { officeId } of await auditChains(pool)) {
    signal?.throwIfAborted();
    try {
      const c = await checkAuditChain(pool, officeId);
      sum.chains++;
      sum.rows += c.rows;
      // The log goes to another region every hour, where nobody on this server can rewrite it: a log
      // written anew together with its checks no longer agrees with these lines (ADR-0077).
      if (c.headId && c.headHash) {
        log('info', 'audit.head', { officeId, headId: c.headId, hash: c.headHash });
      }
      if (c.result !== 'ok') {
        sum.broken++;
        log('error', 'audit.chain.broken', { officeId, result: c.result, rowId: c.brokenId });
      }
    } catch (e) {
      failed++;
      log('error', 'audit.check.failed', { officeId, code: errorCode(e) });
    }
  }
  log(sum.broken || failed ? 'error' : 'info', 'audit.check.done', { ...sum, failed });
  if (failed) throw new Error(`${failed} audit chains could not be checked`);
  return sum;
}

/** The code only: a database message may quote values of a row. */
export const errorCode = (e: unknown): string => {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : e instanceof Error ? e.name : 'unknown';
};
