/**
 * Reading the audit log (ADR-0065): every column of every audited table has a Bulgarian
 * name; only the owner of the office reads it; filters, days in Bulgarian time, pages and the
 * names of the records. Data is fictitious.
 */
import {
  AUDIT_DETAIL_TABLES,
  AUDIT_FIELD_LABEL,
  AUDIT_TABLE_LABEL,
  AUDIT_TECHNICAL_FIELDS,
  auditValue,
} from '@kantora/domain';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUDIT_PAGE_SIZE, auditLog, type AuditFilter } from './audit';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
let second: string;
let stranger: Ctx;
let account: string;

async function newUser(): Promise<string> {
  const id = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [id, 'Т', `${id}@test.local`],
  );
  return id;
}
async function office(): Promise<Ctx> {
  const userId = await newUser();
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Журнал') AS id`)).rows[0]!.id,
  );
  return { userId, officeId, companyId: await company({ userId, officeId }, 'Първа ООД') };
}
const company = (t: TenantContext, name: string) =>
  withTenant(
    app,
    t,
    async (c) =>
      (await c.query<{ id: string }>('SELECT app.create_company($1) AS id', [name])).rows[0]!.id,
  );
async function member(role: string): Promise<Ctx> {
  const userId = await newUser();
  const token = randomBytes(16).toString('hex');
  await withTenant(app, owner, (c) =>
    c.query(
      'INSERT INTO app.invitation (office_id, email, role, token_hash, invited_by) VALUES ($1, $2, $3, $4, $5)',
      [
        owner.officeId,
        `${userId}@test.local`,
        role,
        createHash('sha256').update(token).digest(),
        owner.userId,
      ],
    ),
  );
  await withUser(app, userId, (c) => c.query('SELECT app.accept_invitation($1)', [token]));
  await withTenant(app, owner, (c) =>
    c.query('INSERT INTO app.company_access VALUES ($1, $2, $3)', [
      owner.officeId,
      userId,
      owner.companyId,
    ]),
  );
  return { ...owner, userId };
}
const read = (t: Ctx, f: AuditFilter = {}) =>
  auditLog(app, { userId: t.userId, officeId: t.officeId }, f);

beforeAll(async () => {
  owner = await office();
  stranger = await office();
  second = await company({ userId: owner.userId, officeId: owner.officeId }, 'Втора ООД');
  account = await withTenant(app, owner, async (c) => {
    const id = (
      await c.query<{ id: string }>(
        `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, '601', 'Материали') RETURNING id`,
        [owner.officeId, owner.companyId],
      )
    ).rows[0]!.id;
    await c.query(`UPDATE app.account SET name = 'Разходи за материали' WHERE id = $1`, [id]);
    return id;
  });
});

describe('names', () => {
  it('every audited table and each of its columns is named or technical', async () => {
    const r = await admin.query<{ t: string; col: string }>(
      `SELECT c.relname AS t, a.attname AS col
       FROM pg_trigger g JOIN pg_proc p ON p.oid = g.tgfoid AND p.proname = 'audit_row'
       JOIN pg_class c ON c.oid = g.tgrelid
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped`,
    );
    expect(r.rows.length).toBeGreaterThan(300);
    const missing = r.rows
      .filter(
        (x) =>
          !(x.t in AUDIT_TABLE_LABEL) ||
          !(x.col in AUDIT_FIELD_LABEL || AUDIT_TECHNICAL_FIELDS.includes(x.col)),
      )
      .map((x) => `${x.t}.${x.col}`);
    expect(missing).toEqual([]);
  });
});

describe('who reads the log', () => {
  it('the owner; no other role, and nobody from another office', async () => {
    expect((await read(owner)).rows.length).toBeGreaterThan(0);
    for (const role of ['chief_accountant', 'accountant', 'payroll', 'read_only']) {
      expect((await read(await member(role))).rows, role).toEqual([]);
    }
    const ids = new Set((await read(owner)).rows.map((r) => r.id));
    expect((await read(stranger)).rows.some((r) => ids.has(r.id))).toBe(false);
    // Naming someone else's company or record gives nothing.
    expect((await read(stranger, { company: owner.companyId })).rows).toEqual([]);
    expect((await read(stranger, { recordId: account })).rows).toEqual([]);
    // A member of one office who names the other one.
    expect((await read({ ...stranger, officeId: owner.officeId })).rows).toEqual([]);
  });
});

describe('filters and pages', () => {
  it('the history of one record: old and new value, author, name of the record', async () => {
    const p = await read(owner, { table: 'account', recordId: account });
    expect(p.rows.map((r) => r.action)).toEqual(['UPDATE', 'INSERT']);
    const u = p.rows[0]!;
    expect(u.old_values).toEqual({ name: 'Материали' });
    expect(u.new_values).toEqual({ name: 'Разходи за материали' });
    expect([u.user_name, u.company, u.actor]).toEqual(['Т', 'Първа ООД', 'user']);
    expect(p.labels.get(`account:${account}`)).toBe('601 Разходи за материали');
  });

  it('by company, by office level, by action, by user', async () => {
    const one = await read(owner, { company: second });
    expect(one.rows.length).toBeGreaterThan(0);
    expect(one.rows.every((r) => r.company_id === second)).toBe(true);
    const level = await read(owner, { company: 'office' });
    expect(level.rows.length).toBeGreaterThan(0);
    expect(level.rows.every((r) => r.company_id === null)).toBe(true);
    const upd = await read(owner, { action: 'UPDATE' });
    expect(upd.rows.every((r) => r.action === 'UPDATE')).toBe(true);
    expect((await read(owner, { userId: randomUUID() })).rows).toEqual([]);
  });

  it('days are Bulgarian days', async () => {
    const day = (d: Date) =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(d);
    const at = (await read(owner, { recordId: account })).rows[0]!.at;
    const f = (from: string, to: string) => read(owner, { recordId: account, from, to });
    expect((await f(day(at), day(at))).rows.length).toBeGreaterThan(0);
    const before = day(new Date(at.getTime() - 86_400_000));
    const after = day(new Date(at.getTime() + 86_400_000));
    expect((await f(before, before)).rows).toEqual([]);
    expect((await f(after, after)).rows).toEqual([]);
  });

  it('pages follow each other without a gap or a repeat, also while others write', async () => {
    const all: string[] = [];
    const first = await read(owner, { details: true });
    expect(first.rows).toHaveLength(AUDIT_PAGE_SIZE);
    await company({ userId: owner.userId, officeId: owner.officeId }, 'Трета ООД');
    let page = first;
    for (;;) {
      all.push(...page.rows.map((r) => r.id));
      if (!page.next) break;
      page = await read(owner, { details: true, before: page.next });
    }
    expect(new Set(all).size).toBe(all.length);
    const n = await admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.audit_log WHERE office_id = $1 AND id <= $2',
      [owner.officeId, all[0]],
    );
    expect(all.length).toBe(n.rows[0]!.n);
  });

  it('rows of larger records are left out until asked for', async () => {
    await withTenant(app, owner, async (c) => {
      const t = await c.query<{ id: string }>(
        `INSERT INTO app.entry_template (office_id, company_id, name) VALUES ($1, $2, 'Ш') RETURNING id`,
        [owner.officeId, owner.companyId],
      );
      await c.query(
        `INSERT INTO app.entry_template_line (office_id, company_id, template_id, line_no, account_id, side)
         VALUES ($1, $2, $3, 1, $4, 'D')`,
        [owner.officeId, owner.companyId, t.rows[0]!.id, account],
      );
    });
    const names = (p: Awaited<ReturnType<typeof read>>) => p.rows.map((r) => r.table_name);
    expect(names(await read(owner)).some((t) => AUDIT_DETAIL_TABLES.includes(t))).toBe(false);
    expect(names(await read(owner, { details: true }))[0]).toBe('entry_template_line');
    expect(names(await read(owner, { table: 'entry_template_line' }))).toHaveLength(1);
  });

  it('a secret is written in the log but never becomes text', async () => {
    const p = await read(owner, { table: 'invitation' });
    const hash = p.rows.map((r) => r.new_values?.token_hash).find(Boolean);
    expect(hash).toBeTruthy();
    expect(auditValue('token_hash', hash, () => null)).toBe('защитена стойност');
  });
});
