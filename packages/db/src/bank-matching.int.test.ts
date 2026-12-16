/**
 * Разнасяне in the DATABASE (migration 20261216100000, ADR-0027): open documents read from
 * the ledger, suggestions, the posted entry, part payments, the rest on another account,
 * the IBAN learnt from a confirmed match, undo by reversal, locked periods, currency,
 * roles and isolation. Names, numbers and IBANs are fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  parseCamt053,
  pickCamtStatements,
  type StatementMapping,
  type StatementRow,
} from '@kantora/domain';
import { createBankAccount } from './bank-accounts';
import { importStatement, loadImportProfile, statementLines } from './bank-import';
import { matchScreen, postMatch, undoMatch, type MatchRequest } from './bank-matching';
import { setStatementClosing, statementReconciliation } from './bank-reconciliation';
import { parseFieldKeys } from './field-crypto';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const key = () => randomBytes(32).toString('base64');
const keys = parseFieldKeys(`v1:${key()}`, 'v1', key());

const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};
const IBAN_OWN = iban('TEST00000000000201');
const IBAN_USD = iban('TEST00000000000202');
const IBAN_ALFA = iban('TEST00000000000298');

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
const acc: Record<string, string> = {};
const cp: Record<string, string> = {};
let bankAccount = '';
let usdAccount = '';
let currency = '';

const YEAR = new Date().getFullYear();
const day = (m: number, d: number) =>
  `${YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

async function newUser(): Promise<string> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  return userId;
}

async function company(name: string): Promise<Ctx> {
  const userId = await newUser();
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office($1) AS id`, [name])).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company($1) AS id`, [name])).rows[0]!.id,
  );
  return { userId, officeId, companyId };
}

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
  return { userId, officeId: owner.officeId, companyId: owner.companyId };
}

/** A posted entry: Дт `debit` / Кт `credit`; the party account line carries the document. */
async function post(
  date: string,
  debit: string,
  credit: string,
  amount: string,
  party: { counterpartyId: string; number: string } | null,
): Promise<void> {
  await withTenant(app, owner, async (c) => {
    const period = (
      await c.query<{ id: string }>(
        'SELECT id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
        [date],
      )
    ).rows[0]!.id;
    const e = (
      await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, $4, 'Документ', $5) RETURNING id`,
        [owner.officeId, owner.companyId, period, date, owner.userId],
      )
    ).rows[0]!.id;
    const isParty = (a: string) => [acc.c411, acc.c401].includes(a) && party;
    let n = 0;
    for (const [a, side] of [
      [debit, 'D'],
      [credit, 'C'],
    ] as const) {
      await c.query(
        `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount, description,
                                       counterparty_id, document_number, document_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'ред', $8, $9, $10)`,
        [
          owner.officeId,
          owner.companyId,
          e,
          ++n,
          a,
          side,
          amount,
          isParty(a) ? party!.counterpartyId : null,
          isParty(a) ? party!.number : null,
          isParty(a) ? date : null,
        ],
      );
    }
    await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [e]);
  });
}

const mapping: StatementMapping = {
  headerRows: 1,
  date: 0,
  amount: 1,
  debit: null,
  credit: null,
  counterparty: 2,
  counterpartyIban: 3,
  description: 4,
  reference: 5,
};
let fileNo = 0;
/** Imports the rows as one statement and returns the ids of its lines. */
async function statement(rows: Partial<StatementRow>[], account = bankAccount): Promise<string[]> {
  return (await statementWithId(rows, account)).lines;
}
async function statementWithId(
  rows: Partial<StatementRow>[],
  account = bankAccount,
): Promise<{ id: string; lines: string[] }> {
  const sha = createHash('sha256').update(`f${++fileNo}${randomUUID()}`).digest('hex');
  const r = await importStatement(app, owner, keys, {
    bankAccountId: account,
    fileName: `${fileNo}.csv`,
    sha256: sha,
    rows: rows.map((x, i) => ({
      row: i + 2,
      date: day(3, 10),
      amount: '0',
      counterparty: '',
      counterpartyIban: null,
      description: '',
      reference: `R${fileNo}-${i}`,
      ...x,
    })),
    mapping,
    commit: true,
  });
  if (!r.committed) throw new Error(JSON.stringify(r.problems));
  return {
    id: r.statementId!,
    lines: (await statementLines(app, owner, keys, r.statementId!)).map((l) => l.id),
  };
}

const pay = (
  transactionId: string,
  allocations: MatchRequest['allocations'],
  rest: MatchRequest['rest'] = null,
  ctx: Ctx = owner,
) => postMatch(app, ctx, { transactionId, allocations, rest });

const doc = (number: string, amount: string, party = cp.alfa!, account = acc.c411!) => ({
  accountId: account,
  counterpartyId: party,
  documentNumber: number,
  amount,
});

async function balance(accountId: string): Promise<string> {
  return withTenant(
    app,
    owner,
    async (c) =>
      (
        await c.query<{ v: string }>(
          `SELECT coalesce(sum(CASE side WHEN 'D' THEN amount ELSE -amount END), 0)::text AS v
           FROM app.journal_line l JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
           WHERE l.account_id = $1`,
          [accountId],
        )
      ).rows[0]!.v,
  );
}

beforeAll(async () => {
  owner = await company('Разнасяне ООД');
  await withTenant(app, owner, async (c) => {
    for (const [k, code, name, party] of [
      ['c503', '503', 'Разплащателна сметка', false],
      ['c504', '504', 'Сметка в USD', false],
      ['c411', '411', 'Клиенти', true],
      ['c401', '401', 'Доставчици', true],
      ['c702', '702', 'Приходи от услуги', false],
      ['c602', '602', 'Разходи за външни услуги', false],
      ['c629', '629', 'Банкови такси', false],
    ] as const) {
      acc[k] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [owner.officeId, owner.companyId, code, name, party],
        )
      ).rows[0]!.id;
    }
    for (const [k, name] of [
      ['alfa', 'Клиент Алфа ООД'],
      ['beta', 'Бета ЕООД'],
      ['supp', 'Доставчик Гама АД'],
    ] as const) {
      cp[k] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.counterparty (office_id, company_id, name) VALUES ($1, $2, $3) RETURNING id`,
          [owner.officeId, owner.companyId, name],
        )
      ).rows[0]!.id;
    }
    await c.query(
      `INSERT INTO app.vat_setting (office_id, company_id, customer_account_id, supplier_account_id)
       VALUES ($1, $2, $3, $4)`,
      [owner.officeId, owner.companyId, acc.c411, acc.c401],
    );
    currency = (
      await c.query<{ v: string }>(
        `SELECT ledger_currency::text AS v FROM app.fiscal_year WHERE year = $1`,
        [YEAR],
      )
    ).rows[0]!.v;
  });
  const b = await createBankAccount(app, owner, keys, {
    name: 'Разплащателна',
    bankName: 'Тест банка',
    iban: IBAN_OWN,
    currency,
    accountId: acc.c503!,
  });
  if (!b.ok) throw new Error(b.error);
  bankAccount = b.id;
  const u = await createBankAccount(app, owner, keys, {
    name: 'Доларова',
    bankName: 'Тест банка',
    iban: IBAN_USD,
    currency: 'USD',
    accountId: acc.c504!,
  });
  if (!u.ok) throw new Error(u.error);
  usdAccount = u.id;
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('bank matching (ADR-0027)', () => {
  it('suggests the invoice named in the description and posts Дт bank / Кт customer with its document', async () => {
    await post(day(3, 1), acc.c411!, acc.c702!, '120.00', {
      counterpartyId: cp.alfa!,
      number: '0000000123',
    });
    await post(day(3, 2), acc.c411!, acc.c702!, '120.00', {
      counterpartyId: cp.beta!,
      number: '0000000124',
    });
    const [id] = await statement([
      {
        amount: '120.00',
        counterparty: 'KLIENT ALFA OOD',
        counterpartyIban: IBAN_ALFA,
        description: 'ф-ра 123',
      },
    ]);
    const s = await matchScreen(app, owner, keys, id!);
    expect(s?.blocker).toBeNull();
    expect(s?.items.map((i) => i.documentNumber)).toEqual(['0000000123', '0000000124']);
    expect(s?.suggestions[0]?.allocations.map((a) => a.item.documentNumber)).toEqual([
      '0000000123',
    ]);
    expect(s?.suggestions[0]?.reasons).toEqual(['number', 'name', 'amount']);

    const r = await pay(id!, [doc('0000000123', '120.00')]);
    expect(r.ok).toBe(true);
    const after = await matchScreen(app, owner, keys, id!);
    expect([after?.line.status, after?.line.matchedCounterparty, after?.line.entryNumber]).toEqual([
      'posted',
      'Клиент Алфа ООД',
      r.ok ? r.entryNumber : null,
    ]);
    expect(await balance(acc.c503!)).toBe('120.00');
    // The ledger shows the document as paid: it is no longer open.
    const [next] = await statement([{ amount: '120.00', description: 'друго' }]);
    expect(
      (await matchScreen(app, owner, keys, next!))?.items.map((i) => i.documentNumber),
    ).toEqual(['0000000124']);
  });

  it('a later line from the same IBAN is recognised by it, without a name', async () => {
    await post(day(3, 3), acc.c411!, acc.c702!, '75.00', {
      counterpartyId: cp.alfa!,
      number: '0000000130',
    });
    const [id] = await statement([
      { amount: '75.00', counterpartyIban: IBAN_ALFA, description: 'плащане' },
    ]);
    const s = await matchScreen(app, owner, keys, id!);
    expect(s?.suggestions[0]?.allocations[0]?.item.documentNumber).toBe('0000000130');
    expect(s?.suggestions[0]?.reasons).toContain('iban');
    // The IBAN is never shown in clear outside the screen of the line.
    const raw = await admin.query<{ t: string }>(
      `SELECT row_to_json(t)::text AS t FROM app.bank_transaction t WHERE id = $1`,
      [id],
    );
    expect(raw.rows[0]!.t.includes(IBAN_ALFA)).toBe(false);
  });

  it('part payments leave the rest open; paying more than is open is refused', async () => {
    await post(day(3, 4), acc.c411!, acc.c702!, '500.00', {
      counterpartyId: cp.beta!,
      number: 'B-500',
    });
    const [first, second, third] = await statement([
      { amount: '200.00', description: 'аванс по B-500' },
      { amount: '350.00', description: 'B-500' },
      { amount: '300.00', description: 'B-500 остатък' },
    ]);
    const s = await matchScreen(app, owner, keys, first!);
    expect(s?.suggestions[0]?.partial).toBe(true);
    expect((await pay(first!, [doc('B-500', '200.00', cp.beta)])).ok).toBe(true);
    expect(await pay(second!, [doc('B-500', '350.00', cp.beta)])).toEqual({
      ok: false,
      problems: ['Документ № B-500: сумата е над неплатения остатък 300.00.'],
    });
    expect((await pay(third!, [doc('B-500', '300.00', cp.beta)])).ok).toBe(true);
    expect(await pay(second!, [doc('B-500', '350.00', cp.beta)])).toEqual({
      ok: false,
      problems: ['Документ № B-500 вече не е отворен. Презаредете екрана.'],
    });
  });

  it('a supplier payment with the bank fee as the rest: Дт supplier and fee / Кт bank', async () => {
    await post(day(3, 5), acc.c602!, acc.c401!, '80.00', {
      counterpartyId: cp.supp!,
      number: 'G-77',
    });
    const [id] = await statement([
      { amount: '-85.00', counterparty: 'GAMA', description: 'G-77 и такса' },
    ]);
    const s = await matchScreen(app, owner, keys, id!);
    expect(s?.items.map((i) => [i.documentNumber, i.flow])).toEqual([['G-77', '-80.00']]);
    expect(await pay(id!, [doc('G-77', '80.00', cp.supp, acc.c401)])).toEqual({
      ok: false,
      problems: ['Разнесени са 80.00, а сумата на реда е 85.00. Разликата се отнася по сметка.'],
    });
    const before = await balance(acc.c503!);
    const r = await pay(id!, [doc('G-77', '80.00', cp.supp, acc.c401)], {
      accountId: acc.c629!,
      counterpartyId: null,
      amount: '5.00',
    });
    expect(r.ok).toBe(true);
    expect([await balance(acc.c401!), await balance(acc.c629!)]).toEqual(['0.00', '5.00']);
    expect(Number(await balance(acc.c503!)) - Number(before)).toBe(-85);
    expect(await pay(id!, [doc('G-77', '80.00', cp.supp, acc.c401)])).toEqual({
      ok: false,
      problems: ['Редът вече е разнесен.'],
    });
  });

  it('the rest cannot be the bank account itself; analytics required by the account are enforced', async () => {
    const [id] = await statement([{ amount: '10.00', description: 'неизвестно' }]);
    expect(
      await pay(id!, [], { accountId: acc.c503!, counterpartyId: null, amount: '10.00' }),
    ).toEqual({
      ok: false,
      problems: ['Остатъкът не може да е по сметката на банката.'],
    });
    const r = await pay(id!, [], { accountId: acc.c411!, counterpartyId: null, amount: '10.00' });
    expect(r).toEqual({ ok: false, problems: [expect.stringMatching(/изисква контрагент/)] });
    // An advance from a counterparty: on the customer account without a document.
    expect(
      (await pay(id!, [], { accountId: acc.c411!, counterpartyId: cp.beta!, amount: '10.00' })).ok,
    ).toBe(true);
  });

  it('a match is undone by reversal; the document is open again', async () => {
    await post(day(3, 6), acc.c411!, acc.c702!, '42.00', {
      counterpartyId: cp.alfa!,
      number: 'U-1',
    });
    const [id, probe] = await statement([
      { amount: '42.00', description: 'U-1' },
      { amount: '42.00', description: 'проба' },
    ]);
    expect((await pay(id!, [doc('U-1', '42.00')])).ok).toBe(true);
    const open = async () =>
      (await matchScreen(app, owner, keys, probe!))?.items.some((i) => i.documentNumber === 'U-1');
    expect(await open()).toBe(false);
    expect(await undoMatch(app, owner, id!)).toEqual({ ok: true });
    expect(await open()).toBe(true);
    expect((await matchScreen(app, owner, keys, id!))?.line.status).toBe('open');
    expect(await undoMatch(app, owner, id!)).toEqual({
      ok: false,
      problems: ['Редът не е разнесен.'],
    });
    // A posted line cannot be reopened directly, without the reversal.
    expect((await pay(id!, [doc('U-1', '42.00')])).ok).toBe(true);
    await expect(
      withTenant(app, owner, (c) =>
        c.query(
          `UPDATE app.bank_transaction SET status = 'open', entry_id = NULL, counterparty_id = NULL WHERE id = $1`,
          [id],
        ),
      ),
    ).rejects.toThrow('Разнасянето се отменя само със сторно на статията.');
  });

  it('a locked period accepts neither a match nor its undo', async () => {
    await post(day(5, 1), acc.c411!, acc.c702!, '60.00', {
      counterpartyId: cp.alfa!,
      number: 'L-1',
    });
    const [a, b] = await statement([
      { date: day(5, 10), amount: '30.00', description: 'L-1' },
      { date: day(5, 11), amount: '30.00', description: 'L-1' },
    ]);
    expect((await pay(a!, [doc('L-1', '30.00')])).ok).toBe(true);
    const p5 = await withTenant(
      app,
      owner,
      async (c) =>
        (await c.query<{ id: string }>('SELECT id FROM app.period WHERE month = 5')).rows[0]!.id,
    );
    await withTenant(app, owner, (c) =>
      c.query('UPDATE app.period SET locked_at = now(), locked_by = $2 WHERE id = $1', [
        p5,
        owner.userId,
      ]),
    );
    try {
      expect((await matchScreen(app, owner, keys, b!))?.blocker).toMatch(/е заключен/);
      expect(await pay(b!, [doc('L-1', '30.00')])).toEqual({
        ok: false,
        problems: [expect.stringMatching(/е заключен/)],
      });
      expect((await undoMatch(app, owner, a!)).ok).toBe(false);
    } finally {
      await withTenant(app, owner, (c) =>
        c.query('UPDATE app.period SET locked_at = NULL, locked_by = NULL WHERE id = $1', [p5]),
      );
    }
  });

  it('a line of an account in another currency than the books is not matched here', async () => {
    const [id] = await statement([{ amount: '10.00', description: 'USD' }], usdAccount);
    const s = await matchScreen(app, owner, keys, id!);
    expect(s?.blocker).toMatch(/Сметката е в USD/);
    expect(s?.items).toEqual([]);
    expect(
      (await pay(id!, [], { accountId: acc.c702!, counterpartyId: null, amount: '10.00' })).ok,
    ).toBe(false);
  });

  it('open documents reconcile with the ledger: their sum is the balance of the party accounts', async () => {
    const [probeIn] = await statement([{ amount: '1.00', description: 'проба' }]);
    const [probeOut] = await statement([{ amount: '-1.00', description: 'проба' }]);
    const sum = async (id: string) =>
      ((await matchScreen(app, owner, keys, id))?.items ?? []).reduce(
        (s, i) => s + Number(i.flow) * 100,
        0,
      );
    // The advance from Бета (10.00, no document) is on 411 but is not an open document.
    expect((await sum(probeIn!)) / 100).toBe(Number(await balance(acc.c411!)) + 10);
    expect((await sum(probeOut!)) / 100).toBe(Number(await balance(acc.c401!)));
  });

  it('roles and isolation: read-only cannot match; another company sees nothing', async () => {
    const [id] = await statement([{ amount: '5.00', description: 'роли' }]);
    const ro = await member('read_only');
    expect((await matchScreen(app, ro, keys, id!))?.line.id).toBe(id);
    expect(
      (await pay(id!, [], { accountId: acc.c702!, counterpartyId: null, amount: '5.00' }, ro)).ok,
    ).toBe(false);
    expect(await matchScreen(app, await member('payroll'), keys, id!)).toBeNull();
    const other = await company('Друга ООД');
    expect(await matchScreen(app, { ...other, companyId: owner.companyId }, keys, id!)).toBeNull();
    expect(
      (await pay(id!, [], { accountId: acc.c702!, counterpartyId: null, amount: '5.00' }, other))
        .ok,
    ).toBe(false);
  });
});

describe('bank reconciliation (ADR-0028)', () => {
  let account = '';
  let ledgerAccount = '';
  beforeAll(async () => {
    ledgerAccount = await withTenant(
      app,
      owner,
      async (c) =>
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, '5031', 'Втора сметка') RETURNING id`,
            [owner.officeId, owner.companyId],
          )
        ).rows[0]!.id,
    );
    const b = await createBankAccount(app, owner, keys, {
      name: 'Равняване',
      bankName: 'Тест банка',
      iban: iban('TEST00000000000203'),
      currency,
      accountId: ledgerAccount,
    });
    if (!b.ok) throw new Error(b.error);
    account = b.id;
  });

  it('books + lines not yet posted = the closing balance of the bank; any other entry shows as the difference', async () => {
    await post(day(6, 1), acc.c411!, acc.c702!, '100.00', {
      counterpartyId: cp.alfa!,
      number: 'R-1',
    });
    const { id, lines } = await statementWithId(
      [
        { date: day(6, 10), amount: '100.00', description: 'R-1' },
        { date: day(6, 11), amount: '-20.00', description: 'такса' },
        { date: day(6, 12), amount: '7.00', description: 'неразнесен' },
      ],
      account,
    );
    const [inLine, fee] = lines;
    expect(await statementReconciliation(app, owner, id)).toMatchObject({
      lastLineDate: day(6, 12),
      closingDate: null,
      result: null,
    });
    expect((await pay(inLine!, [doc('R-1', '100.00')])).ok).toBe(true);
    expect(
      (await pay(fee!, [], { accountId: acc.c629!, counterpartyId: null, amount: '20.00' })).ok,
    ).toBe(true);

    expect(
      await setStatementClosing(app, owner, id, { date: day(6, 30), balance: '87.00' }),
    ).toEqual({
      ok: true,
    });
    expect((await statementReconciliation(app, owner, id))?.result).toEqual({
      ledger: '80.00',
      unposted: '7.00',
      expected: '87.00',
      closing: '87.00',
      difference: '0.00',
      ok: true,
    });
    // The bank says 90: three are missing from the books.
    await setStatementClosing(app, owner, id, { date: day(6, 30), balance: '90' });
    expect((await statementReconciliation(app, owner, id))?.result?.difference).toBe('3.00');
    // An entry on the bank account outside any statement is a difference too.
    await setStatementClosing(app, owner, id, { date: day(6, 30), balance: '87.00' });
    await post(day(6, 20), ledgerAccount, acc.c702!, '5.00', null);
    expect((await statementReconciliation(app, owner, id))?.result?.difference).toBe('-5.00');
    // A date before the entry: it is not counted.
    await setStatementClosing(app, owner, id, { date: day(6, 15), balance: '87.00' });
    expect((await statementReconciliation(app, owner, id))?.result?.ok).toBe(true);
  });

  it('another accountant may type the closing balance; read-only may not; the file never changes', async () => {
    const { id } = await statementWithId([{ date: day(6, 13), amount: '1.00' }], account);
    expect(
      await setStatementClosing(app, await member('accountant'), id, {
        date: day(6, 13),
        balance: '-12.30',
      }),
    ).toEqual({ ok: true });
    expect(
      await setStatementClosing(app, await member('read_only'), id, {
        date: day(6, 13),
        balance: '1.00',
      }),
    ).toEqual({ ok: false, error: 'Нямате право да променяте извлечението.' });
    expect((await statementReconciliation(app, owner, id))?.closingBalance).toBe('-12.30');
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`UPDATE app.bank_statement SET file_name = 'x.csv' WHERE id = $1`, [id]),
      ),
    ).rejects.toThrow(/permission denied/);
    expect(await setStatementClosing(app, owner, id, null)).toEqual({ ok: true });
  });

  it('a currency account is not compared; a shared ledger account is named', async () => {
    const { id } = await statementWithId([{ date: day(6, 14), amount: '1.00' }], usdAccount);
    await setStatementClosing(app, owner, id, { date: day(6, 14), balance: '1.00' });
    const r = await statementReconciliation(app, owner, id);
    expect([r?.blocker, r?.result]).toEqual([expect.stringMatching(/в USD/), null]);
    const own = (await statementReconciliation(
      app,
      owner,
      (await statementWithId([{ date: day(6, 16), amount: '2.00' }])).id,
    ))!;
    expect(own.sharedWith).toEqual([]);
  });

  it('a CAMT.053 statement brings the bank balances; they cannot be changed', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>
 <GrpHdr><MsgId>M</MsgId><CreDtTm>${day(7, 2)}T10:00:00</CreDtTm></GrpHdr>
 <Stmt><Id>C1</Id><Acct><Id><IBAN>${iban('TEST00000000000203')}</IBAN></Id><Ccy>${currency}</Ccy></Acct>
  <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="${currency}">10.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${day(7, 1)}</Dt></Dt></Bal>
  <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="${currency}">14.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${day(7, 2)}</Dt></Dt></Bal>
  <Ntry><Amt Ccy="${currency}">4.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>${day(7, 2)}</Dt></BookgDt><AcctSvcrRef>CAMT-1</AcctSvcrRef><BkTxCd/></Ntry>
 </Stmt></BkToCstmrStmt></Document>`;
    const parsed = parseCamt053(xml);
    if (!parsed.ok) throw new Error(parsed.error);
    const pick = pickCamtStatements(parsed, { iban: iban('TEST00000000000203'), currency });
    if (!pick.ok) throw new Error(pick.error);
    const r = await importStatement(app, owner, keys, {
      bankAccountId: account,
      fileName: 'c1.xml',
      sha256: createHash('sha256').update(xml).digest('hex'),
      rows: pick.rows,
      mapping: null,
      commit: true,
      format: 'camt053',
      opening: pick.opening,
      closing: pick.closing,
    });
    expect([r.committed, r.problems]).toEqual([true, []]);
    const rec = await statementReconciliation(app, owner, r.statementId!);
    expect(rec).toMatchObject({
      format: 'camt053',
      opening: { date: day(7, 1), balance: '10.00' },
      closingDate: day(7, 2),
      closingBalance: '14.00',
    });
    // Open lines of the account up to the date: 7.00 and 1.00 above, 4.00 of this file.
    expect(rec?.result).toMatchObject({ unposted: '12.00', closing: '14.00' });
    expect(
      await setStatementClosing(app, owner, r.statementId!, { date: day(7, 2), balance: '1.00' }),
    ).toEqual({ ok: false, error: 'Крайното салдо идва от файла на банката и не се променя.' });
    expect(await setStatementClosing(app, owner, r.statementId!, null)).toMatchObject({
      ok: false,
    });
    // The CSV import keeps its column mapping; CAMT.053 leaves it untouched.
    expect(await loadImportProfile(app, owner, account)).toEqual(mapping);
  });
});
