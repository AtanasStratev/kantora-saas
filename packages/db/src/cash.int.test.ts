/**
 * Cash desks and cash orders in the DATABASE (migration 20261215100000, ADR-0025): posting
 * with its entry, numbering without gaps, the cash balance never below zero, the warning
 * of the cash payment limit, annulment by reversal, immutability, locked periods, the
 * cash book against the trial balance, roles and isolation. Names are fictitious.
 */
import Decimal from 'decimal.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  annulCashOrder,
  cashBookReport,
  cashDesks,
  cashOrderDocument,
  cashOrders,
  createCashDesk,
  postCashOrder,
  type CashOrderInput,
} from './cash';
import { trialBalance } from './reports';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const YEAR = new Date().getFullYear();
const day = (m: number, d: number) =>
  `${YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
let desk: string;
const acc: Record<string, string> = {};
let periods: Record<number, string> = {};
let cp: string;

async function company(): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Каса') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company('Каса ООД') AS id`)).rows[0]!.id,
  );
  return { userId, officeId, companyId };
}

async function member(role: string): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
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
  return { userId, officeId: owner.officeId, companyId: owner.companyId };
}

beforeAll(async () => {
  owner = await company();
  await withTenant(app, owner, async (c) => {
    for (const [code, needs] of [
      ['501', false],
      ['503', false],
      ['411', true],
      ['602', false],
    ] as const) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty, needs_document)
           VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`, needs],
        )
      ).rows[0]!.id;
    }
    cp = (
      await c.query<{ id: string }>(
        `INSERT INTO app.counterparty (office_id, company_id, name) VALUES ($1, $2, 'Клиент') RETURNING id`,
        [owner.officeId, owner.companyId],
      )
    ).rows[0]!.id;
    periods = Object.fromEntries(
      (await c.query<{ id: string; month: number }>('SELECT id, month FROM app.period')).rows.map(
        (p) => [p.month, p.id],
      ),
    );
  });
  const d = await createCashDesk(app, owner, { name: 'Централна каса', accountId: acc['501']! });
  if (!d.ok) throw new Error(d.error);
  desk = d.id;
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

const order = (over: Partial<CashOrderInput> = {}): CashOrderInput => ({
  deskId: desk,
  kind: 'receipt',
  orderDate: day(3, 2),
  personName: 'Иван Иванов',
  counterpartyId: null,
  basis: 'Теглене от банката',
  amount: '100.00',
  contraAccountId: acc['503']!,
  documentNumber: null,
  documentDate: null,
  confirmLimit: false,
  ...over,
});

describe('cash orders (ADR-0025)', () => {
  it('posts with its entry; receipts and payments are numbered separately without gaps', async () => {
    const r1 = await postCashOrder(app, owner, order());
    const p1 = await postCashOrder(
      app,
      owner,
      order({
        kind: 'payment',
        orderDate: day(3, 3),
        amount: '30.00',
        basis: 'Материали',
        contraAccountId: acc['602']!,
      }),
    );
    const r2 = await postCashOrder(app, owner, order({ orderDate: day(3, 4), amount: '50.00' }));
    expect([r1, p1, r2].map((r) => (r.ok ? r.number : r))).toEqual([1, 1, 2]);
    expect((await cashDesks(app, owner)).map((d) => d.accountLabel)).toEqual(['501 Сметка 501']);
  });

  it('the cash never goes below zero; a refused order takes no number', async () => {
    const r = await postCashOrder(
      app,
      owner,
      order({
        kind: 'payment',
        orderDate: day(3, 3),
        amount: '200.00',
        contraAccountId: acc['602']!,
      }),
    );
    expect(r).toMatchObject({
      ok: false,
      problems: [expect.stringMatching(/отрицателна на 03\.03/)],
    });
    // An earlier-dated payment that the later receipts would cover is still refused on its own day.
    const next = await postCashOrder(
      app,
      owner,
      order({
        kind: 'payment',
        orderDate: day(3, 5),
        amount: '20.00',
        contraAccountId: acc['602']!,
      }),
    );
    expect(next).toMatchObject({ ok: true, number: 2 });
  });

  it('warns at the cash payment limit (чл. 3) and posts only after confirmation', async () => {
    const big = order({ orderDate: day(3, 6), amount: '6000.00' });
    const w = await postCashOrder(app, owner, big);
    expect(w).toMatchObject({
      ok: false,
      problems: [],
      limitWarning: expect.stringMatching(/5112,92 EUR/),
    });
    expect(await postCashOrder(app, owner, { ...big, confirmLimit: true })).toMatchObject({
      ok: true,
      number: 3,
    });
  });

  it('the analytics of the contra account are required, as for any entry', async () => {
    const r = await postCashOrder(
      app,
      owner,
      order({ orderDate: day(3, 7), contraAccountId: acc['411']! }),
    );
    expect(r.ok).toBe(false);
    const ok = await postCashOrder(
      app,
      owner,
      order({
        orderDate: day(3, 7),
        contraAccountId: acc['411']!,
        counterpartyId: cp,
        documentNumber: 'Ф-1',
        documentDate: day(3, 1),
      }),
    );
    expect(ok).toMatchObject({ ok: true, number: 4 });
  });

  it('the cash book equals the account in the trial balance (CLAUDE.md, rule 5)', async () => {
    const book = (await cashBookReport(app, owner, desk, periods[3]!))!;
    const tb = await trialBalance(app, owner, periods[3]!, 3, 3);
    const row = tb.rows.find((r) => r.code === '501')!;
    expect(book.closing).toBe(new Decimal(row.cd).minus(row.cc).toFixed(2));
    expect([book.opening, book.receipts, book.payments, book.withoutOrder]).toEqual([
      '0.00',
      '6250.00',
      '50.00',
      0,
    ]);
    expect(book.days[0]).toMatchObject({ date: day(3, 2), opening: '0.00', closing: '100.00' });
  });

  it('annulment reverses the entry, keeps the number; an annulment that would leave the cash negative is refused', async () => {
    const list = await cashOrders(app, owner, desk, periods[3]!);
    const year = await cashOrders(app, owner, desk, periods[9]!, true);
    expect(year.map((o) => o.id)).toEqual(expect.arrayContaining(list.map((o) => o.id)));
    const pay1 = list.find((o) => o.kind === 'payment' && o.number === 1)!;
    const rec1 = list.find((o) => o.kind === 'receipt' && o.number === 1)!;
    // Annulling the first receipt (100 on 02.03) would leave 03.03 at −30 (payment № 1).
    expect(await annulCashOrder(app, owner, rec1.id)).toMatchObject({
      ok: false,
      problems: [expect.stringMatching(/отрицателна на 03\.03/)],
    });
    expect(await annulCashOrder(app, owner, pay1.id)).toEqual({ ok: true });
    expect(await annulCashOrder(app, owner, pay1.id)).toEqual({
      ok: false,
      problems: ['Ордерът вече е анулиран.'],
    });
    const doc = (await cashOrderDocument(app, owner, pay1.id))!;
    expect([doc.status, doc.number, doc.currency]).toEqual(['annulled', 1, 'EUR']);
    const book = (await cashBookReport(app, owner, desk, periods[3]!))!;
    expect(book.days.flatMap((d) => d.lines).some((l) => l.order?.annulment)).toBe(true);
    // In the account the reversal swaps the sides; in the book it is a payment of −30.
    expect([book.receipts, book.payments]).toEqual(['6250.00', '20.00']);
  });

  it('a posted order never changes or disappears', async () => {
    const id = (await cashOrders(app, owner, desk, periods[3]!))[0]!.id;
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`UPDATE app.cash_order SET amount = 1 WHERE id = $1`, [id]),
      ),
    ).rejects.toThrow(/не се променя/);
    await expect(
      withTenant(app, owner, (c) => c.query('DELETE FROM app.cash_order WHERE id = $1', [id])),
    ).rejects.toThrow(/permission denied/);
  });

  it('a locked period takes no order and no annulment', async () => {
    const id = (await cashOrders(app, owner, desk, periods[3]!)).find(
      (o) => o.status === 'posted' && o.kind === 'payment',
    )!.id;
    await withTenant(app, owner, (c) =>
      c.query('UPDATE app.period SET locked_at = now(), locked_by = $2 WHERE id = $1', [
        periods[3],
        owner.userId,
      ]),
    );
    try {
      expect((await postCashOrder(app, owner, order({ orderDate: day(3, 20) }))).ok).toBe(false);
      expect((await annulCashOrder(app, owner, id)).ok).toBe(false);
    } finally {
      await withTenant(app, owner, (c) =>
        c.query('UPDATE app.period SET locked_at = NULL, locked_by = NULL WHERE id = $1', [
          periods[3],
        ]),
      );
    }
  });

  it('roles and isolation: read-only cannot post, payroll and another office see nothing', async () => {
    const ro = await postCashOrder(app, await member('read_only'), order({ orderDate: day(4, 1) }));
    expect(ro.ok).toBe(false);
    const seen = (ctx: Ctx) =>
      withTenant(app, ctx, async (c) => (await c.query('SELECT 1 FROM app.cash_order')).rowCount);
    expect(await seen(await member('payroll'))).toBe(0);
    const other = await company();
    expect(await seen({ ...other, companyId: owner.companyId })).toBe(0);
    expect(
      (await createCashDesk(app, await member('accountant'), { name: 'Х', accountId: acc['503']! }))
        .ok,
    ).toBe(false);
  });
});
