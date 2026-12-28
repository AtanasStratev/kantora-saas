/** Subscriptions, the panel and the lost phone (ADR-0072): who may do what, and when nothing is written. */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  officeSubscription,
  panel,
  resetMemberTwoFactor,
  subscriptionPayments,
} from './subscription';
import { withTenant, withUser } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const auth = new pg.Pool({ connectionString: process.env.AUTH_DATABASE_URL });
const panelPool = new pg.Pool({ connectionString: process.env.PANEL_DATABASE_URL });
const U = {
  owner: randomUUID(),
  member: randomUUID(),
  both: randomUUID(),
  other: randomUUID(),
  operator: randomUUID(),
};
let office = '';
let otherOffice = '';
const us = panel(panelPool, U.operator);

/** As the schema owner: the only way to move the clock of a subscription into the past. */
async function asSystem(sql: string, args: unknown[] = []) {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.system_actor', 'support', true)`);
    await c.query(sql, args);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}
const today = async (plus: number) =>
  (
    await admin.query<{ d: string }>(
      `SELECT ((now() AT TIME ZONE 'Europe/Sofia')::date + $1::int)::text AS d`,
      [plus],
    )
  ).rows[0]!.d;
const setUntil = async (days: number) =>
  asSystem(
    `UPDATE app.office SET subscription_until = $2, subscription_status = 'active' WHERE id = $1`,
    [office, await today(days)],
  );
const asOwner = <T>(fn: (c: pg.PoolClient) => Promise<T>) =>
  withTenant(app, { userId: U.owner, officeId: office }, fn);
const newCompany = () => asOwner((c) => c.query(`SELECT app.create_company('Фирма')`));
async function protect(userId: string) {
  await auth.query(
    `INSERT INTO auth."twoFactor" (secret, "backupCodes", "userId") VALUES ('s', 'b', $1)`,
    [userId],
  );
  await auth.query('UPDATE auth."user" SET "twoFactorEnabled" = true WHERE id = $1', [userId]);
  await auth.query(
    `INSERT INTO auth.account ("accountId", "providerId", "userId", password) VALUES ($1::uuid::text, 'credential', $1::uuid, 'hash')`,
    [userId],
  );
  await auth.query(
    `INSERT INTO auth.session ("userId", token, "expiresAt") VALUES ($1, $2, now() + interval '1 hour')`,
    [userId, randomUUID()],
  );
}
async function protection(userId: string) {
  const r = await admin.query<{ codes: number; sessions: number; on: boolean; password: boolean }>(
    `SELECT (SELECT count(*)::int FROM auth."twoFactor" WHERE "userId" = $1) AS codes,
            (SELECT count(*)::int FROM auth.session WHERE "userId" = $1) AS sessions,
            (SELECT "twoFactorEnabled" FROM auth."user" WHERE id = $1) AS on,
            (SELECT password IS NOT NULL FROM auth.account WHERE "userId" = $1) AS password`,
    [userId],
  );
  return r.rows[0];
}
const GONE = { codes: 0, sessions: 0, on: false, password: false };
const KEPT = { codes: 1, sessions: 1, on: true, password: true };

beforeAll(async () => {
  for (const id of Object.values(U)) {
    await admin.query('INSERT INTO auth."user" (id, name, email) VALUES ($1, $2, $3)', [
      id,
      `Абонамент ${id.slice(0, 4)}`,
      `${id}@test.local`,
    ]);
  }
  const register = (id: string) =>
    withUser(app, id, async (c) => {
      const r = await c.query<{ id: string }>(
        `SELECT app.register_office('Кантора Абонамент') AS id`,
      );
      return r.rows[0]!.id;
    });
  office = await register(U.owner);
  otherOffice = await register(U.other);
  for (const id of [U.member, U.both]) {
    await asSystem(`INSERT INTO app.users (id, email, full_name) VALUES ($1, $2, 'Член')`, [
      id,
      `${id}@test.local`,
    ]);
    await asSystem(`INSERT INTO app.office_membership VALUES ($1, $2, 'accountant')`, [office, id]);
  }
  await asSystem(`INSERT INTO app.office_membership VALUES ($1, $2, 'accountant')`, [
    otherOffice,
    U.both,
  ]);
  await admin.query('INSERT INTO app.panel_operator (user_id) VALUES ($1)', [U.operator]);
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end(), auth.end(), panelPool.end()]);
});

describe('the term', () => {
  it('a new office has 30 days, and its owner cannot give it more', async () => {
    const s = await asOwner(officeSubscription);
    expect(s).toMatchObject({ status: 'trial', state: 'ok', daysLeft: 30, until: await today(30) });
    for (const sql of [
      `UPDATE app.office SET subscription_until = '2099-12-31'`,
      `UPDATE app.office SET subscription_status = 'active'`,
      `INSERT INTO app.subscription_payment (office_id, paid_on, amount, paid_until) VALUES ('${office}', now(), 1, now())`,
      'DELETE FROM app.subscription_payment',
    ]) {
      await expect(asOwner((c) => c.query(sql))).rejects.toThrow(/permission denied/);
    }
    await asOwner((c) => c.query(`UPDATE app.office SET name = 'Кантора Абонамент 1'`));
  });

  it('works to the last day and 14 more, then nothing is written', async () => {
    const at = async (days: number) => {
      await setUntil(days);
      return (await asOwner(officeSubscription))!.state;
    };
    expect(await at(0)).toBe('ok');
    expect(await at(-1)).toBe('grace');
    expect(await at(-14)).toBe('grace');
    await newCompany();
    expect(await at(-15)).toBe('read_only');
    await expect(newCompany()).rejects.toThrow(/абонаментът ѝ е изтекъл/);
    await expect(asOwner((c) => c.query(`UPDATE app.office SET name = 'Друго'`))).rejects.toThrow(
      /само за четене/,
    );
    // Not only the screens: a background job too, whatever it calls itself.
    await expect(
      asSystem(`UPDATE app.company SET name = 'Друго' WHERE office_id = $1`, [office]),
    ).rejects.toThrow(/само за четене/);
  });

  it('read-only still leaves reading, the export and taking access away', async () => {
    const n = await asOwner((c) => c.query('SELECT 1 FROM app.company'));
    expect(n.rowCount).toBe(1);
    await asOwner((c) => c.query('SELECT app.request_export(NULL)'));
    await expect(
      asOwner((c) =>
        c.query(`UPDATE app.office_membership SET role = 'payroll' WHERE user_id = $1`, [U.both]),
      ),
    ).rejects.toThrow(/само за четене/);
    await asOwner((c) => c.query('DELETE FROM app.office_membership WHERE user_id = $1', [U.both]));
    await setUntil(30);
    await asSystem(`INSERT INTO app.office_membership VALUES ($1, $2, 'accountant')`, [
      office,
      U.both,
    ]);
  });
});

describe('the panel', () => {
  it('its role reads no table at all', async () => {
    const { rows } = await admin.query<{ t: string }>(
      `SELECT n.nspname || '.' || c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('app', 'auth') AND c.relkind IN ('r', 'v', 'p')
         AND has_table_privilege('kantora_panel', c.oid, 'SELECT, INSERT, UPDATE, DELETE')`,
    );
    expect(rows).toEqual([]);
    await expect(panelPool.query('SELECT 1 FROM app.company')).rejects.toThrow(/permission denied/);
    // Nor any function besides its own.
    const f = await admin.query<{ f: string }>(
      `SELECT p.proname::text AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'app' AND p.prorettype <> 'trigger'::regtype AND has_function_privilege('kantora_panel', p.oid, 'EXECUTE')
       ORDER BY 1`,
    );
    expect(f.rows.map((r) => r.f)).toEqual([
      'is_panel_operator',
      'panel_annul_payment',
      'panel_history',
      'panel_offices',
      'panel_payments',
      'panel_record_payment',
      'panel_reset_two_factor',
      'panel_set_term',
      'panel_suspend',
    ]);
  });

  it('gives nothing to someone who is not an operator, even an owner', async () => {
    const them = panel(panelPool, U.owner);
    expect(await them.isOperator()).toBe(false);
    expect(await them.offices()).toEqual([]);
    expect(await them.payments(office)).toEqual([]);
    expect((await them.history()).rows).toEqual([]);
    for (const attempt of [
      () => them.setTerm(office, '2099-12-31', 'x'),
      () => them.suspend(otherOffice, true, 'x'),
      () =>
        them.recordPayment(office, {
          paidOn: '2026-01-01',
          amount: '1',
          until: '2099-12-31',
          note: '',
        }),
      () => them.annulPayment(office, randomUUID(), 'x'),
      () => them.resetTwoFactor(otherOffice, `${U.other}@test.local`, 'x'),
    ]) {
      await expect(attempt()).rejects.toThrow(/Нямате достъп до панела/);
    }
    await expect(app.query('SELECT * FROM app.panel_offices()')).rejects.toThrow(
      /permission denied/,
    );
  });

  it('an operator is never a member of an office, in either order', async () => {
    await expect(
      withUser(app, U.operator, (c) => c.query(`SELECT app.register_office('Наша')`)),
    ).rejects.toThrow(/Служебен профил/);
    await expect(
      admin.query('INSERT INTO app.panel_operator (user_id) VALUES ($1)', [U.owner]),
    ).rejects.toThrow(/Член на кантора/);
  });

  it('shows counts, and a payment extends the term and is seen by the owner alone', async () => {
    const [o] = await us.offices(office);
    expect(o).toMatchObject({ companies: 1, members: 3, state: 'ok', lastPaidOn: null });
    const until = await today(395);
    const paid = { paidOn: await today(0), amount: '120.50', until, note: 'Фактура 1' };
    await expect(us.recordPayment(office, { ...paid, until: await today(30) })).rejects.toThrow(
      /след сегашния/,
    );
    await expect(us.recordPayment(office, { ...paid, paidOn: await today(1) })).rejects.toThrow(
      /бъдещето/,
    );
    await expect(us.recordPayment(office, { ...paid, amount: '0' })).rejects.toThrow(/по-голяма/);
    await us.recordPayment(office, paid);
    expect((await us.offices(office))[0]).toMatchObject({ status: 'active', until });
    expect(await asOwner(subscriptionPayments)).toMatchObject([
      { amount: '120.50', paidUntil: until, note: 'Фактура 1', annulReason: null },
    ]);
    const as = (userId: string, officeId: string) =>
      withTenant(app, { userId, officeId }, subscriptionPayments);
    expect(await as(U.member, office)).toEqual([]);
    expect(await as(U.other, office)).toEqual([]);
    expect(await as(U.other, otherOffice)).toEqual([]);

    const [p] = await us.payments(office);
    await expect(us.annulPayment(otherOffice, p!.id, 'грешка')).rejects.toThrow(/Няма такова/);
    await us.annulPayment(office, p!.id, 'грешка');
    await expect(us.annulPayment(office, p!.id, 'пак')).rejects.toThrow(/вече е анулирано/);
    expect((await us.payments(office))[0]!.annulReason).toBe('грешка');
  });

  it('stops an office at once and starts it again; a payment alone does not start it', async () => {
    await us.suspend(office, true, 'по молба');
    await expect(us.suspend(office, true, 'пак')).rejects.toThrow(/вече е такова/);
    await expect(newCompany()).rejects.toThrow(/спрян/);
    await us.recordPayment(office, {
      paidOn: await today(0),
      amount: '10',
      until: await today(800),
      note: '',
    });
    await expect(newCompany()).rejects.toThrow(/спрян/);
    await us.suspend(office, false, 'платено');
    await newCompany();
    await us.setTerm(office, await today(60), 'корекция');
    expect((await us.offices(office))[0]!.until).toBe(await today(60));
  });

  it('writes who did it in its own log and „support“ in the log of the office', async () => {
    const { rows } = await us.history({ officeId: office });
    expect(rows.map((r) => r.action)).toEqual([
      'term',
      'resumed',
      'payment',
      'suspended',
      'payment_annulled',
      'payment',
    ]);
    expect(rows[0]).toMatchObject({
      operator: `Абонамент ${U.operator.slice(0, 4)}`,
      details: { reason: 'корекция', until: await today(60), until_before: await today(800) },
    });
    const log = await admin.query<{ actor: string; user_id: string | null }>(
      `SELECT DISTINCT actor, user_id FROM app.audit_log
       WHERE office_id = $1 AND table_name = 'subscription_payment'`,
      [office],
    );
    expect(log.rows).toEqual([{ actor: 'system:support', user_id: null }]);
    const broken = await admin.query<{ id: string | null }>(
      'SELECT app.verify_audit_chain($1) AS id',
      [office],
    );
    expect(broken.rows[0]!.id).toBeNull();
    for (const sql of ['DELETE FROM app.panel_log', `UPDATE app.panel_log SET action = 'term'`]) {
      await expect(admin.query(sql)).rejects.toThrow();
    }
  });
});

describe('the lost phone', () => {
  beforeAll(async () => {
    for (const id of [U.owner, U.member, U.both, U.other]) await protect(id);
  });
  const reset = (userId: string, officeId: string, whose: string) =>
    withTenant(app, { userId, officeId }, (c) => resetMemberTwoFactor(c, whose));

  it('only the owner resets, only a member, not themselves and nobody of another office', async () => {
    await expect(reset(U.member, office, U.both)).rejects.toThrow(/Само собственикът/);
    await expect(reset(U.other, otherOffice, U.member)).rejects.toThrow(/Само собственикът/);
    await expect(reset(U.other, office, U.member)).rejects.toThrow(/Само собственикът/);
    await expect(reset(U.owner, office, U.owner)).rejects.toThrow(/Профил/);
    await expect(reset(U.owner, office, U.both)).rejects.toThrow(/и в друга кантора/);
    for (const id of [U.owner, U.member, U.both, U.other])
      expect(await protection(id)).toEqual(KEPT);
  });

  it('takes away the codes, the password and the sessions, also of a read-only office', async () => {
    await us.suspend(office, true, 'проба');
    expect(await reset(U.owner, office, U.member)).toMatchObject({
      email: `${U.member}@test.local`,
    });
    await us.suspend(office, false, 'проба');
    expect(await protection(U.member)).toEqual(GONE);
    const e = await admin.query<{ kind: string }>(
      'SELECT kind FROM auth.event WHERE user_id = $1 ORDER BY id DESC LIMIT 1',
      [U.member],
    );
    expect(e.rows[0]!.kind).toBe('two_factor_reset_by_owner');
  });

  it('we reset an owner or someone of several offices, never a colleague', async () => {
    const mail = (id: string) => `${id}@test.local`;
    await expect(us.resetTwoFactor(office, mail(U.member), 'видео')).rejects.toThrow(/„Екип“/);
    await expect(us.resetTwoFactor(office, mail(U.other), 'видео')).rejects.toThrow(/няма човек/);
    await expect(us.resetTwoFactor(office, mail(U.owner), ' ')).rejects.toThrow(/самоличността/);
    expect(await protection(U.owner)).toEqual(KEPT);
    await us.resetTwoFactor(office, mail(U.owner).toUpperCase(), 'видео разговор');
    await us.resetTwoFactor(office, mail(U.both), 'видео разговор');
    expect(await protection(U.owner)).toEqual(GONE);
    expect(await protection(U.both)).toEqual(GONE);
    expect(await protection(U.other)).toEqual(KEPT);
    expect((await us.history({ officeId: office })).rows[0]).toMatchObject({
      action: 'two_factor_reset',
      details: { user: U.both, checked: 'видео разговор' },
    });
  });
});
