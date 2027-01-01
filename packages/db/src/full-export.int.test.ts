/**
 * The full export and the deletion of an office (ADR-0068): nothing is left out, the books in
 * the file agree with the ledger, protected values are readable for the owner and absent for
 * the chief accountant; an office waiting for deletion is read-only; deletion removes all of
 * it and nothing of another office. All names and identifiers are fictitious.
 */
import Decimal from 'decimal.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBankAccount } from './bank-accounts';
import { createContract, createEmployee } from './employees';
import { parseFieldKeys } from './field-crypto';
import {
  accountingYears,
  cancelOfficeDeletion,
  csvCell,
  CSV_BOM,
  exportColumnLabel,
  exportHistory,
  exportTableLabel,
  exportTables,
  exportedTables,
  finishExport,
  NOT_EXPORTED,
  officeDeletion,
  officesToPurge,
  OWNER_ONLY_TABLES,
  purgeOfficeStep,
  requestExport,
  requestOfficeDeletion,
  startExport,
  type ExportScope,
} from './full-export';
import { calculatePayrollRun, approvePayrollRun } from './payroll-runs';
import { savePayrollSetting } from './payroll-preview';
import { trialBalance } from './reports';
import { snapshotPool, withTenant, withUser, type TenantContext } from './tenant';
import { startCompanyIn } from './test-year';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const worker = new pg.Pool({ connectionString: process.env.WORKER_DATABASE_URL });
afterAll(() => Promise.all([admin.end(), app.end(), worker.end()]));
const key = () => randomBytes(32).toString('base64');
const keys = parseFieldKeys(`v1:${key()}`, 'v1', key());

type Ctx = TenantContext & { companyId: string };
const EGN = '9999000041';
/** ISO 13616 check digits around a made-up BBAN. */
const iban = (() => {
  const bban = 'TEST99990000009999';
  const digits = `${bban}BG00`.replace(/[A-Z]/g, (x) => String(x.charCodeAt(0) - 55));
  return `BG${String(98n - (BigInt(digits) % 97n)).padStart(2, '0')}${bban}`;
})();

async function newUser(): Promise<string> {
  const id = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [id, 'Т', `${id}@test.local`],
  );
  return id;
}
const createCompany = async (t: TenantContext, name: string) => {
  const id = await withTenant(
    app,
    t,
    async (c) =>
      (await c.query<{ id: string }>('SELECT app.create_company($1) AS id', [name])).rows[0]!.id,
  );
  await startCompanyIn(admin, id, 2026);
  return id;
};
const register = (userId: string, name: string) =>
  withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>('SELECT app.register_office($1) AS id', [name])).rows[0]!.id,
  );

async function member(owner: Ctx, role: string): Promise<Ctx> {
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

/** Two companies; the first with posted entries, a payroll, a bank account and a locked month. */
async function office(name: string): Promise<Ctx> {
  const userId = await newUser();
  const officeId = await register(userId, name);
  const t = { userId, officeId, companyId: await createCompany({ userId, officeId }, 'Пълна ООД') };
  await createCompany(t, 'Празна ЕООД');
  await withTenant(app, t, async (c) => {
    for (let i = 0; i < 3; i++) {
      const y = (await c.query<{ y: number }>('SELECT max(year) AS y FROM app.fiscal_year'))
        .rows[0]!.y;
      if (y < 2026) await c.query('SELECT app.add_fiscal_year($1)', [y + 1]);
    }
  });
  const cash = await withTenant(app, t, async (c) => {
    const account = async (code: string, title: string) =>
      (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id`,
          [officeId, t.companyId, code, title],
        )
      ).rows[0]!.id;
    const a = await account('9501', 'Каса "Център"; главна');
    const b = await account('9502', '=HYPERLINK("http://example.test")');
    await c.query(
      `INSERT INTO app.counterparty (office_id, company_id, name) VALUES ($1, $2, $3)`,
      [officeId, t.companyId, "+359 ред 1\nред 2 'x'"],
    );
    const p = (
      await c.query<{ id: string; month: number }>(
        `SELECT p.id, p.month FROM app.period p JOIN app.fiscal_year y ON y.id = p.fiscal_year_id
         WHERE y.year = 2026 AND p.month <= 3 ORDER BY p.month`,
      )
    ).rows;
    for (const [i, amount] of ['100.10', '0.05', '2300.99'].entries()) {
      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [officeId, t.companyId, p[i]!.id, `2026-0${i + 1}-15`, `Операция ${i}`, userId],
        )
      ).rows[0]!.id;
      for (const [n, acc, side] of [
        [1, a, 'D'],
        [2, b, 'C'],
      ] as const) {
        await c.query(
          `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [officeId, t.companyId, id, n, acc, side, amount],
        );
      }
      await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [id]);
    }
    await c.query('UPDATE app.period SET locked_at = now(), locked_by = $2 WHERE id = $1', [
      p[0]!.id,
      userId,
    ]);
    return a;
  });
  const ok = <T extends { ok: boolean }>(r: T) => {
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r as Extract<T, { ok: true }>;
  };
  ok(
    await createBankAccount(app, t, keys, {
      name: 'Разплащателна',
      bankName: 'Тест',
      iban,
      currency: 'EUR',
      accountId: cash,
    }),
  );
  const person = ok(
    await createEmployee(
      app,
      t,
      keys,
      {
        fullName: 'Анна Измислена',
        idKind: 'egn',
        personId: EGN,
        birthDate: '1985-03-01',
        address: 'ул. Измислена 1',
        iban: '',
      },
      '2026-12-18',
    ),
  );
  ok(
    await createContract(app, t, keys, person.id, {
      kind: 'labor',
      number: '1/2026',
      signedOn: '2026-01-05',
      startDate: '2026-01-06',
      endDate: null,
      term: {
        positionName: 'Счетоводител',
        positionCode: '24111001',
        salary: '2345.67',
        hoursPerDay: '8',
      },
    }),
  );
  await savePayrollSetting(app, t, { activityRow: '70', kidDivision: '69' });
  const run = ok(await calculatePayrollRun(app, t, keys, 2026, 3, ''));
  ok(await approvePayrollRun(app, t, keys, run.id));
  return t;
}

/** Reads the CSV back, undoing the apostrophe. */
function parse(csv: string): Record<string, string>[] {
  expect(csv.startsWith(CSV_BOM)).toBe(true);
  const rows: string[][] = [[]];
  for (const m of csv.slice(1).matchAll(/(?:"((?:[^"]|"")*)"|([^;\r\n]*))(;|\r\n|$)/g)) {
    if (m.index === csv.length - 1) break;
    rows.at(-1)!.push(m[1] === undefined ? m[2]! : m[1].replace(/""/g, '"'));
    if (m[3] === '\r\n') rows.push([]);
  }
  rows.pop();
  const [head, ...body] = rows;
  return body.map((r) => {
    expect(r.length).toBe(head!.length);
    return Object.fromEntries(head!.map((h, i) => [h, r[i]!.replace(/^'(?=['=+\-@\t\r])/, '')]));
  });
}

async function exported(t: TenantContext, companyId: string | null, scope: ExportScope = 'full') {
  const text = new Map<string, string>();
  const ctx = { userId: t.userId, officeId: t.officeId, ...(companyId ? { companyId } : {}) };
  const files = await withTenant(
    app,
    ctx,
    (c) =>
      exportTables(c, {
        companyId,
        scope,
        keys,
        write: async (table, s) => {
          text.set(table, (text.get(table) ?? '') + s);
        },
      }),
    { snapshot: true },
  );
  return {
    files,
    text,
    all: [...text.values()].join('\n'),
    rows: (n: string) => parse(text.get(n)!),
  };
}

let owner: Ctx;
let other: Ctx;
beforeAll(async () => {
  owner = await office('Експорт');
  other = await office('Друга');
}, 60_000);

describe('what is in the export', () => {
  it('every table is exported or listed with the reason; every column has a name', async () => {
    const names = await withTenant(app, owner, async (c) => ({
      office: await exportedTables(c, 'office', 'full'),
      company: await exportedTables(c, 'company', 'full'),
    }));
    const all = (
      await admin.query<{ t: string }>(
        `SELECT relname AS t FROM pg_class WHERE relnamespace = 'app'::regnamespace AND relkind IN ('r', 'p')`,
      )
    ).rows.map((r) => r.t);
    const got = new Set([...names.office, ...names.company].map((t) => t.name));
    expect(all.filter((t) => !got.has(t)).sort()).toEqual(Object.keys(NOT_EXPORTED).sort());
    const unnamed = [...names.office, ...names.company].flatMap((t) => [
      ...(exportTableLabel(t.name) ? [] : [t.name]),
      ...t.columns
        .map((x) => x.name)
        .filter((x) => !/_index$/.test(x) && x !== 'token_hash')
        .map((x) => x.replace(/_enc$/, ''))
        .filter((x) => !exportColumnLabel(x))
        .map((x) => `${t.name}.${x}`),
    ]);
    expect(unnamed).toEqual([]);
  });

  it('has every row of the company, and none of another', async () => {
    const e = await exported(owner, owner.companyId);
    for (const f of e.files) {
      const own = f.table === 'company' ? 'id' : 'company_id';
      const n = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM app."${f.table}" WHERE "${own}" = $1`,
        [owner.companyId],
      );
      expect({ table: f.table, rows: f.rows }).toEqual({ table: f.table, rows: n.rows[0]!.n });
      expect(e.text.has(f.table)).toBe(f.rows > 0);
      if (f.rows > 0) expect(e.rows(f.table).length).toBe(f.rows);
    }
    expect(e.files.find((f) => f.table === 'journal_line')!.rows).toBe(6);
    expect(e.all).not.toContain(other.companyId);
    const o = await exported(owner, null);
    expect(o.files.map((f) => f.table).sort()).toEqual(
      [
        'audit_check',
        'audit_log',
        'data_export',
        'invitation',
        'office',
        'office_deletion',
        'office_membership',
        'subscription_payment',
        'users',
      ].sort(),
    );
    expect(o.rows('users')).toHaveLength(1);
    expect(o.rows('audit_log').every((r) => r.company_id === '')).toBe(true);
    expect(o.all).not.toContain(other.officeId);
  });

  it('agrees with the trial balance, read in the same moment', async () => {
    const lines = (await exported(owner, owner.companyId)).rows('journal_line');
    const sum = (side: string) =>
      lines
        .filter((l) => l.side === side)
        .reduce((s, l) => s.plus(l.amount!), new Decimal(0))
        .toFixed(2);
    expect([sum('D'), sum('C')]).toEqual(['2401.14', '2401.14']);
    const tb = await withTenant(
      app,
      owner,
      async (c) => {
        const { years, payrollRuns } = await accountingYears(c, 'full');
        expect(payrollRuns).toHaveLength(1);
        const y = years.find((x) => x.year === 2026)!;
        expect(y.hasEntries).toBe(true);
        const r = await trialBalance(snapshotPool(c), owner, y.periods.at(-1)!.id, 1, 12);
        // The outer transaction goes on after the report has "committed".
        const ro = await c.query<{ v: string }>(
          `SELECT current_setting('transaction_read_only') AS v`,
        );
        expect(ro.rows[0]!.v).toBe('on');
        return r;
      },
      { snapshot: true },
    );
    expect(tb.reconciled).toBe(true);
    expect(Object.values(tb.totals)).toContain(sum('D'));
  });

  it('protected values are readable for the owner; no ciphertext and no index', async () => {
    const e = await exported(owner, owner.companyId);
    expect(e.rows('employee')[0]).toMatchObject({ egn: EGN, address: 'ул. Измислена 1' });
    expect(e.rows('contract_term')[0]).toMatchObject({ salary: '2345.67' });
    expect(e.rows('bank_account')[0]).toMatchObject({ iban });
    expect(JSON.parse(e.rows('payroll_slip')[0]!.data!)).toBeTypeOf('object');
    expect(e.all).not.toMatch(/v1\.[A-Za-z0-9_-]{30,}/);
    expect(
      e.files.flatMap((f) => f.columns).filter((x) => /_(index|enc)$|token_hash/.test(x.name)),
    ).toEqual([]);
    expect(e.rows('audit_log').some((r) => r.new_values!.includes('защитена стойност'))).toBe(true);
    // Only where they belong: never in the log.
    for (const [table, text] of e.text) {
      if (text.includes(EGN)) expect(table).toBe('employee');
    }
  });

  it('texts come back exactly, and none is a formula', async () => {
    const e = await exported(owner, owner.companyId);
    expect(e.rows('account').map((r) => r.name)).toEqual(
      expect.arrayContaining(['Каса "Център"; главна', '=HYPERLINK("http://example.test")']),
    );
    expect(e.rows('counterparty')[0]!.name).toBe("+359 ред 1\nред 2 'x'");
    expect(e.text.get('account')).toContain(`"'=HYPERLINK(""http`);
    expect(e.text.get('account')).not.toMatch(/(^|;)"?=/m);
    expect(csvCell('-5.00', false)).toBe('-5.00');
    expect(csvCell('', true)).toBe('""');
    expect(csvCell(null, true)).toBe('');
    expect(csvCell(`'=x`, true)).toBe(`''=x`);
  });

  it('for the chief accountant: no people, pay or log, by the list and by the database', async () => {
    const chief = await member(owner, 'chief_accountant');
    const e = await exported(chief, owner.companyId, 'accounting');
    const names = e.files.map((f) => f.table);
    expect(names.filter((n) => OWNER_ONLY_TABLES.includes(n))).toEqual([]);
    expect(e.files.find((f) => f.table === 'journal_line')!.rows).toBe(6);
    expect(e.all).not.toContain(EGN);
    expect(e.all).not.toContain('Анна Измислена');
    // The totals for posting are part of accounting (ADR-0050): with one person they are the pay.
    for (const [table, text] of e.text) {
      if (text.includes('2345.67')) expect(table).toBe('payroll_run');
    }
    // The same rows asked for as an owner would: RLS gives none; and nothing else is missing.
    const asOwner = await exported(chief, owner.companyId, 'full');
    const mine = await exported(owner, owner.companyId);
    for (const f of asOwner.files) {
      if (['company_access', 'data_export'].includes(f.table)) continue; // their own only
      const all = mine.files.find((x) => x.table === f.table)!.rows;
      expect([f.table, f.rows]).toEqual([f.table, OWNER_ONLY_TABLES.includes(f.table) ? 0 : all]);
    }
    expect(
      (await withTenant(app, chief, (c) => accountingYears(c, 'accounting'))).payrollRuns,
    ).toEqual([]);
  });
});

describe('who may ask, and for how long', () => {
  const ask = (t: TenantContext, companyId: string | null) =>
    withTenant(app, t, (c) => requestExport(c, companyId));
  const start = (t: TenantContext, id: string) => withTenant(app, t, (c) => startExport(c, id));

  it('the owner all; the chief accountant only a company of theirs; others nothing', async () => {
    const chief = await member(owner, 'chief_accountant');
    const second = await createCompany(owner, 'Чужда за главния ООД');
    for (const [t, company] of [
      [chief, null],
      [chief, second],
      [chief, other.companyId],
      [owner, other.companyId],
      [await member(owner, 'accountant'), owner.companyId],
      [await member(owner, 'payroll'), owner.companyId],
      [await member(owner, 'read_only'), owner.companyId],
      [{ ...other, officeId: owner.officeId }, null],
    ] as const) {
      await expect(ask(t, company)).rejects.toThrow('Нямате право да свалите тези данни.');
    }
    expect(await start(chief, await ask(chief, owner.companyId))).toMatchObject({
      scope: 'accounting',
      companyId: owner.companyId,
    });
    expect(await start(owner, await ask(owner, null))).toMatchObject({
      scope: 'full',
      companyId: null,
    });
    expect((await withTenant(app, chief, exportHistory)).length).toBe(1);
    await expect(
      withTenant(app, owner, (c) => c.query(`UPDATE app.data_export SET bytes = 1`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('works once, for the same person, for ten minutes, and with the rights of now', async () => {
    const chief = await member(owner, 'chief_accountant');
    const id = await ask(owner, null);
    await expect(start(chief, id)).rejects.toThrow('вече не важи');
    await start(owner, id);
    await expect(start(owner, id)).rejects.toThrow('вече не важи');

    const late = await ask(owner, null);
    await asSystem(
      `UPDATE app.data_export SET created_at = now() - interval '11 minutes' WHERE id = $1`,
      [late],
    );
    await expect(start(owner, late)).rejects.toThrow('вече не важи');

    const lost = await ask(chief, owner.companyId);
    await withTenant(app, owner, (c) =>
      c.query('DELETE FROM app.company_access WHERE user_id = $1', [chief.userId]),
    );
    await expect(start(chief, lost)).rejects.toThrow('вече не важи');
  });
});

async function asSystem(sql: string, args: unknown[]) {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.system_actor', 'test', true)`);
    await c.query(sql, args);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
async function wholeExport(t: Ctx) {
  const id = await withTenant(app, t, (c) => requestExport(c, null));
  await withTenant(app, t, (c) => startExport(c, id));
  await withTenant(app, t, (c) => finishExport(c, id, 10, 'a'.repeat(64)));
}
/** Rows of the office in every table that has it. */
async function rowsOf(officeId: string): Promise<Record<string, number>> {
  const tables = (
    await admin.query<{ t: string }>(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'office_id'
       WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'r' AND c.relname <> 'purged_office'`,
    )
  ).rows.map((r) => r.t);
  const out: Record<string, number> = {};
  for (const t of tables) {
    const r = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app."${t}" WHERE office_id = $1`,
      [officeId],
    );
    if (r.rows[0]!.n > 0) out[t] = r.rows[0]!.n;
  }
  return out;
}

describe('deletion of an office', () => {
  const request = (t: Ctx) => withTenant(app, t, requestOfficeDeletion);
  let t: Ctx;
  beforeAll(async () => {
    t = await office('За изтриване');
  }, 60_000);

  it('only by the owner and only after a whole export with nothing changed since', async () => {
    const chief = await member(t, 'chief_accountant');
    await expect(request(chief)).rejects.toThrow('Само собственикът');
    await expect(request(t)).rejects.toThrow('Първо свалете пълния експорт');
    await wholeExport(t);
    await createCompany(t, 'Нова ООД');
    await expect(request(t)).rejects.toThrow('След последния експорт има промени');
    await wholeExport(t);
    const on = await request(t);
    expect(on).toBe(
      (
        await admin.query<{ d: string }>(
          `SELECT ((now() AT TIME ZONE 'Europe/Sofia')::date + 90)::text AS d`,
        )
      ).rows[0]!.d,
    );
    await expect(request(t)).rejects.toThrow('вече е поискано');
    // Everyone in the office sees it, no one elsewhere.
    expect(await withTenant(app, chief, officeDeletion)).toMatchObject({ deleteOn: on });
    expect(await withTenant(app, { ...other, officeId: t.officeId }, officeDeletion)).toBeNull();
    await expect(withTenant(app, chief, cancelOfficeDeletion)).rejects.toThrow('Само собственикът');
  });

  it('meanwhile read-only, for a system job too; reading and exporting work', async () => {
    await expect(createCompany(t, 'Още ООД')).rejects.toThrow('само за четене');
    await expect(
      withTenant(app, t, (c) => c.query(`UPDATE app.account SET name = name || '.'`)),
    ).rejects.toThrow('само за четене');
    await expect(
      asSystem('UPDATE app.office SET name = $2 WHERE id = $1', [t.officeId, 'Х']),
    ).rejects.toThrow('само за четене');
    await wholeExport(t);
    expect((await exported(t, t.companyId)).files.length).toBeGreaterThan(40);
    await createCompany(other, 'Работи ООД'); // another office is not touched
  });

  it('is cancelled, and the office works again', async () => {
    await withTenant(app, t, cancelOfficeDeletion);
    await expect(withTenant(app, t, cancelOfficeDeletion)).rejects.toThrow('Няма искане');
    await createCompany(t, 'Пак работи ООД');
    expect(await withTenant(app, t, officeDeletion)).toBeNull();
  });

  it('after the term everything goes, and nothing of another office', async () => {
    await wholeExport(t);
    await request(t);
    expect(await officesToPurge(worker)).not.toContain(t.officeId);
    await expect(purgeOfficeStep(worker, t.officeId)).rejects.toThrow('not due');
    await expect(
      withTenant(app, t, (c) => c.query('SELECT app.purge_office_step($1)', [t.officeId])),
    ).rejects.toThrow(/permission denied/);
    await asSystem(
      `UPDATE app.office_deletion SET delete_on = (now() AT TIME ZONE 'Europe/Sofia')::date
        WHERE office_id = $1 AND cancelled_at IS NULL`,
      [t.officeId],
    );
    const otherBefore = await rowsOf(other.officeId);
    const triggers = () =>
      admin.query(
        `SELECT tgrelid::regclass::text, tgname, tgenabled FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1, 2`,
      );
    const guards = (await triggers()).rows;
    expect(Object.keys(await rowsOf(t.officeId)).length).toBeGreaterThan(15);
    expect(await officesToPurge(worker)).toContain(t.officeId);

    expect(await purgeOfficeStep(worker, t.officeId)).toBe(false);
    await expect(withTenant(app, t, cancelOfficeDeletion)).rejects.toThrow('Няма искане');
    let steps = 1;
    while (!(await purgeOfficeStep(worker, t.officeId))) steps++;
    expect(steps).toBe(4); // four companies, then the office

    expect(await rowsOf(t.officeId)).toEqual({});
    expect(
      (await admin.query('SELECT 1 FROM app.office WHERE id = $1', [t.officeId])).rowCount,
    ).toBe(0);
    expect(await rowsOf(other.officeId)).toEqual(otherBefore);
    expect((await triggers()).rows).toEqual(guards);
    expect(await officesToPurge(worker)).not.toContain(t.officeId);
    const left = await worker.query('SELECT * FROM app.purged_office WHERE office_id = $1', [
      t.officeId,
    ]);
    expect(left.rowCount).toBe(1);
    expect(Object.keys(left.rows[0] as object).sort()).toEqual([
      'office_id',
      'purged_at',
      'requested_at',
    ]);
    // The person keeps the account and may begin anew; one with an office may not take a second.
    await register(t.userId, 'Ново начало');
    await expect(register(t.userId, 'Втора')).rejects.toThrow('вече е свързан');
  }, 60_000);
});
