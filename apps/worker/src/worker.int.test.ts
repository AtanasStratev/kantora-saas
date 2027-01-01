/**
 * The nightly check of the audit log and the background process (ADR-0067): what a changed,
 * removed or rewritten log looks like; what the process may touch; a job through the queue.
 * Damage is done as a database superuser with the triggers off and only to a test office.
 */
import {
  checkAuditChain,
  finishExport,
  lastAuditCheck,
  requestExport,
  requestOfficeDeletion,
  startExport,
  withTenant,
  withUser,
} from '@kantora/db';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auditCheckOverdue, errorCode, runAuditCheck } from './audit-check';
import type { Log } from './log';
import { runOfficePurge } from './office-purge';
import { startWorker } from './worker';

const url = process.env.WORKER_DATABASE_URL!;
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const worker = new pg.Pool({ connectionString: url });
afterAll(() => Promise.all([admin.end(), app.end(), worker.end()]));

type Office = { userId: string; officeId: string };
let t: Office;

async function office(): Promise<Office> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Верига') AS id`)).rows[0]!.id,
  );
  await withTenant(app, { userId, officeId }, async (c) => {
    await c.query(`SELECT app.create_company('Верига ООД')`);
  });
  return { userId, officeId };
}
const ids = async () =>
  (
    await admin.query<{ id: string }>(
      'SELECT id::text FROM app.audit_log WHERE office_id = $1 ORDER BY id',
      [t.officeId],
    )
  ).rows.map((r) => r.id);
/** What someone with full control of the database could do. */
async function damage(sql: string, args: unknown[]) {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role = replica');
    expect((await c.query(sql, args)).rowCount).toBeGreaterThan(0);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
/** Puts the log back as it was, so the shared test database keeps no broken chain. */
async function keepLog(): Promise<() => Promise<void>> {
  const { officeId } = t;
  const rows = (
    await admin.query<{ rows: string }>(
      `SELECT json_agg(l ORDER BY l.id)::text AS rows FROM app.audit_log l WHERE office_id = $1`,
      [officeId],
    )
  ).rows[0]!.rows;
  return async () => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL session_replication_role = replica');
      await c.query('DELETE FROM app.audit_log WHERE office_id = $1', [officeId]);
      await c.query('DELETE FROM app.audit_check WHERE office_id = $1', [officeId]);
      await c.query(
        `INSERT INTO app.audit_log OVERRIDING SYSTEM VALUE
         SELECT * FROM json_populate_recordset(NULL::app.audit_log, $1::json)`,
        [rows],
      );
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const broken = await admin.query('SELECT app.verify_audit_chain($1) AS id', [officeId]);
    expect(broken.rows).toEqual([{ id: null }]);
  };
}

describe('the chain of one office', () => {
  beforeEach(async () => {
    t = await office();
    return keepLog();
  });
  const check = () => checkAuditChain(worker, t.officeId);

  it('is intact, and stays so as the log grows', async () => {
    const n = (await ids()).length;
    expect(await check()).toMatchObject({ result: 'ok', rows: n, brokenId: null });
    await withTenant(app, t, (c) => c.query(`SELECT app.create_company('Още една ООД')`));
    expect((await check()).rows).toBeGreaterThan(n);
    expect((await check()).result).toBe('ok');
  });

  it.each([
    ['a value', `new_values = new_values || '{"name":"Друго"}'`],
    ['the time', `at = at - interval '1 day'`],
    ['the address', `ip = '10.9.9.9'`],
    ['the user', `user_id = gen_random_uuid()`],
  ])('finds the changed row: %s', async (_what, set) => {
    const row = (await ids())[2]!;
    await damage(`UPDATE app.audit_log SET ${set} WHERE id = $1`, [row]);
    expect(await check()).toMatchObject({ result: 'changed', brokenId: row, rows: 2 });
  });

  it('finds a removed row, by the one after it', async () => {
    const all = await ids();
    await damage('DELETE FROM app.audit_log WHERE id = $1', [all[2]]);
    expect(await check()).toMatchObject({ result: 'changed', brokenId: all[3] });
  });

  it('finds removed last rows and a log written anew, and does not forget them', async () => {
    const all = await ids();
    expect((await check()).result).toBe('ok');
    await damage('DELETE FROM app.audit_log WHERE id = $1', [all.at(-1)]);
    // The rest is a valid chain; only the earlier check knows that there was more.
    expect(await check()).toMatchObject({ result: 'missing', rows: all.length - 1 });
    expect((await check()).result).toBe('missing');
    await withTenant(app, t, (c) => c.query(`SELECT app.create_company('Нова ООД')`));
    expect((await check()).result).toBe('missing');
    await damage('DELETE FROM app.audit_log WHERE office_id = $1', [t.officeId]);
    expect(await check()).toMatchObject({ result: 'missing', rows: 0 });
  });

  it('accepts rows with the older hash, but not after a newer one', async () => {
    const all = await ids();
    const old = (list: string[]) =>
      damage(
        // In order: every row takes the new hash of the one before it.
        `UPDATE app.audit_log l SET hash = app.audit_hash_v1(l) WHERE id = ANY($1::bigint[])`,
        [list],
      );
    await old([all[0]!]);
    await damage(
      `UPDATE app.audit_log l SET prev_hash = (SELECT hash FROM app.audit_log WHERE id = $2) WHERE id = $1`,
      [all[1], all[0]],
    );
    await damage(`UPDATE app.audit_log l SET hash = app.audit_hash(l) WHERE id = $1`, [all[1]]);
    // Row 1 (old formula) and row 2 (new one) fit; row 3 still points to the former row 2.
    expect(await check()).toMatchObject({ result: 'changed', brokenId: all[2], rows: 2 });
    await old([all[1]!]);
    expect(await check()).toMatchObject({ result: 'changed', brokenId: all[2], rows: 2 });
    await damage(`UPDATE app.audit_log l SET hash = app.audit_hash(l) WHERE id = $1`, [all[0]]);
    await damage(
      `UPDATE app.audit_log l SET prev_hash = (SELECT hash FROM app.audit_log WHERE id = $2) WHERE id = $1`,
      [all[1], all[0]],
    );
    await old([all[1]!]);
    expect(await check()).toMatchObject({ result: 'changed', brokenId: all[1], rows: 1 });
  });

  it('shows the result to the owner of the office only; nobody edits it', async () => {
    await check();
    const other = await office();
    expect(await withTenant(app, t, lastAuditCheck)).toMatchObject({ result: 'ok' });
    const foreign = await withTenant(app, other, (c) =>
      c.query('SELECT 1 FROM app.audit_check WHERE office_id = $1', [t.officeId]),
    );
    expect(foreign.rowCount).toBe(0);
    expect(await withTenant(app, other, lastAuditCheck)).toBeNull();
    // Not a member of this office at all.
    expect(await withTenant(app, { ...other, officeId: t.officeId }, lastAuditCheck)).toBeNull();
    for (const sql of [
      `INSERT INTO app.audit_check (office_id, result, row_count) VALUES (app.current_office_id(), 'ok', 0)`,
      `UPDATE app.audit_check SET result = 'ok'`,
      'SELECT app.check_audit_chain(app.current_office_id())',
    ]) {
      await expect(withTenant(app, t, (c) => c.query(sql))).rejects.toThrow(/permission denied/);
    }
    await expect(admin.query('DELETE FROM app.audit_check')).rejects.toThrow(/Одитният журнал/);
  });
});

describe('the background process', () => {
  const logs: { level: string; event: string; fields?: object | undefined }[] = [];
  const log: Log = (level, event, fields) => logs.push({ level, event, fields });
  beforeAll(async () => {
    t = await office();
    return keepLog();
  });

  it('reads no table of the application and nothing of the sign-in', async () => {
    for (const table of [
      'app.audit_log',
      'app.audit_check',
      'app.company',
      'app.office',
      'auth."user"',
    ]) {
      await expect(worker.query(`SELECT 1 FROM ${table}`), table).rejects.toThrow(
        /permission denied/,
      );
    }
  });

  it('refuses to start with a role that goes around the isolation', async () => {
    await expect(startWorker({ url: process.env.DATABASE_URL!, log })).rejects.toThrow(/BYPASSRLS/);
  });

  it('runs the check from the queue, and is scheduled for the night', async () => {
    const queue = `audit-test-${randomBytes(4).toString('hex')}`;
    const row = (await ids())[1]!;
    await damage(`UPDATE app.audit_log SET actor = 'user2' WHERE id = $1`, [row]);
    const purge = `purge-test-${randomBytes(4).toString('hex')}`;
    const w = await startWorker({ url, log, auditQueue: queue, purgeQueue: purge });
    try {
      const plan = (await w.boss.getSchedules()).find((s) => s.name === queue);
      expect(plan).toMatchObject({ cron: '30 2 * * *', timezone: 'Europe/Sofia' });
      const purgePlan = (await w.boss.getSchedules()).find((s) => s.name === purge);
      expect(purgePlan).toMatchObject({ cron: '30 3 * * *', timezone: 'Europe/Sofia' });
      const id = await w.boss.send(queue);
      await expect
        .poll(async () => (await w.boss.findJobs(queue, { id: id! }))[0]?.state, {
          // It reads every chain of the test database, and a development one collects thousands of
          // offices of earlier tests (about 20 ms each).
          timeout: 540_000,
          interval: 500,
        })
        .toBe('completed');
    } finally {
      await w.boss.unschedule(queue);
      await w.boss.deleteQueue(queue);
      await w.boss.unschedule(purge);
      await w.boss.deleteQueue(purge);
      await w.stop();
    }
    expect(logs).toContainEqual({
      level: 'error',
      event: 'audit.chain.broken',
      fields: { officeId: t.officeId, result: 'changed', rowId: row },
    });
    expect(await withTenant(app, t, lastAuditCheck)).toMatchObject({
      result: 'changed',
      brokenId: row,
    });
    expect(await auditCheckOverdue(worker)).toBe(false);
    expect(await auditCheckOverdue(worker, Date.now() + 26 * 3_600_000)).toBe(true);
  }, 600_000);

  it('deletes an office whose term is over and leaves one that still waits (ADR-0068)', async () => {
    const [due, waiting] = [await office(), await office()];
    for (const o of [due, waiting]) {
      const id = await withTenant(app, o, (c) => requestExport(c, null));
      await withTenant(app, o, (c) => startExport(c, id));
      await withTenant(app, o, (c) => finishExport(c, id, 1, '0'.repeat(64)));
      await withTenant(app, o, requestOfficeDeletion);
    }
    await damage(`UPDATE app.office_deletion SET delete_on = delete_on - 90 WHERE office_id = $1`, [
      due.officeId,
    ]);
    expect(await runOfficePurge(worker, log)).toEqual({ purged: 1 });
    const left = await admin.query<{ id: string }>('SELECT id FROM app.office WHERE id = ANY($1)', [
      [due.officeId, waiting.officeId],
    ]);
    expect(left.rows).toEqual([{ id: waiting.officeId }]);
    expect(logs).toContainEqual({
      level: 'info',
      event: 'office.purged',
      fields: { officeId: due.officeId },
    });
    expect(await runOfficePurge(worker, log)).toEqual({ purged: 0 });
  });

  it('a check that cannot run fails the job, and the log has only a code', async () => {
    const closed = new pg.Pool({ connectionString: url });
    await closed.end();
    await expect(runAuditCheck(closed, log)).rejects.toThrow();
    expect(errorCode(Object.assign(new Error('Ключ (egn)=(9999)'), { code: '23505' }))).toBe(
      '23505',
    );
  });
});
