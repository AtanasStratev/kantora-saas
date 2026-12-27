/**
 * What the SAF-T demo companies (ADR-0063) are built with: the demo office of `pnpm db:seed`, a
 * new company with its chart, counterparties and SAF-T header, posting helpers that go through
 * the app's own functions, and the four files written, checked and reconciled. Used only by
 * seed-saft-demo.seed.ts; not exported from the package.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Decimal from 'decimal.js';
import type pg from 'pg';
import type { PoolClient } from 'pg';
import {
  parseXml,
  saftFigures,
  saftReconcileMonthly,
  type SaftFileKind,
  type SaftIssue,
  type VatTreatment,
} from '@kantora/domain';
import { expect } from 'vitest';
import { postCashOrder, type CashOrderInput } from './cash';
import type { FieldKeys } from './field-crypto';
import { writeSaftAnnual } from './saft-annual';
import { saftMonthlyBooks } from './saft-books';
import { checkSaftXml } from './saft-check';
import { logSaftFile, type SaftLogKind } from './saft-history';
import { setAccountSaft } from './saft-mapping';
import {
  saveSaftCompanyProfile,
  setCounterpartySaft,
  writeSaftMonthly,
  type SaftSoftware,
} from './saft-monthly';
import { writeSaftOnDemand } from './saft-ondemand';
import { postStockMovement, type StockMovementInput } from './stock';
import { withTenant, type TenantContext } from './tenant';
import { postVatDocument, saveCompanyVatNumber } from './vat';

export const DEMO_YEAR = 2026;
const SOFTWARE: SaftSoftware = {
  company: 'Кантора',
  id: 'Кантора — счетоводство за кантори',
  version: '1.0',
};
const TAG = (process.env.DEMO_TAG ?? '').replace(/[^a-z0-9]/gi, '').toLowerCase();
const mail = (local: string) => `${local}${TAG ? `-${TAG}` : ''}@kantora.test`;
export const DEMO_OFFICE = `Демо кантора${TAG ? ` ${TAG}` : ''}`;

export type Ctx = TenantContext & { companyId: string };

export const day = (m: number, d: number) =>
  `${DEMO_YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** A Bulgarian IBAN with a valid check (ISO 13616) around a made-up BBAN. */
export const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};

export const none = (): never => {
  throw new Error('row expected');
};

export const must = <T extends { ok: boolean }>(what: string, r: T): T => {
  if (!r.ok) throw new Error(`${what}: ${JSON.stringify(r)}`);
  return r;
};

export type DemoOffice = {
  base: TenantContext;
  userOf: (local: string) => string | undefined;
};

/** The demo office and its owner; refuses if `pnpm db:seed` has not run. */
export async function demoOffice(admin: pg.Pool): Promise<DemoOffice> {
  const users = await admin.query<{ email: string; id: string }>(
    `SELECT email, id FROM auth."user" WHERE email = ANY($1)`,
    [[mail('demo-owner'), mail('demo-chief'), mail('demo-accountant')]],
  );
  const userOf = (local: string) => users.rows.find((u) => u.email === mail(local))?.id;
  const userId = userOf('demo-owner');
  const officeId = (
    await admin.query<{ id: string }>(
      `SELECT o.id FROM app.office o JOIN app.office_membership m ON m.office_id = o.id
        WHERE o.name = $1 AND m.user_id = $2`,
      [DEMO_OFFICE, userId],
    )
  ).rows[0]?.id;
  if (!userId || !officeId) throw new Error('Първо пуснете pnpm db:seed (демо кантората липсва).');
  return { base: { userId, officeId }, userOf };
}

export async function existingCompany(
  admin: pg.Pool,
  office: DemoOffice,
  name: string,
): Promise<Ctx | null> {
  const id = (
    await admin.query<{ id: string }>(
      `SELECT id FROM app.company WHERE office_id = $1 AND name = $2`,
      [office.base.officeId, name],
    )
  ).rows[0]?.id;
  return id ? { ...office.base, companyId: id } : null;
}

/** [code, name, NRA code, type, kept by counterparty] */
export type DemoAccount = readonly [
  string,
  string,
  string,
  'Active' | 'Passive' | 'Bifunctional',
  boolean,
];
/** [key, name, EIK, VAT number, country, city] */
export type DemoParty = readonly [string, string, string | null, string | null, string, string];

export type DemoCompanySpec = {
  name: string;
  eik: string;
  accounts: readonly DemoAccount[];
  parties: readonly DemoParty[];
  address: { street: string; number: string; city: string; postalCode: string; region: string };
};

type EntryLine = {
  code: string;
  side: 'D' | 'C';
  amount: string;
  cp?: string;
  doc?: string;
  /** [currency, amount in it] for a line in a foreign currency. */
  cur?: [string, string];
};

type DocLine = {
  code: string;
  text: string;
  net: string;
  vat: string;
  how: VatTreatment;
  /** The rate for the treatments with tax; default the standard rate. */
  rate?: 'reduced_9';
};

const ZERO: readonly VatTreatment[] = ['zero_ch3', 'zero_icd', 'zero_140_146_173'];
const NO_RATE: readonly VatTreatment[] = [
  'exempt',
  'services_21_2',
  'supply_69_2',
  'triangular_sale',
  'triangular_purchase',
];

/** Posting helpers of one demo company, through the app's functions. */
export class DemoCompany {
  constructor(
    readonly app: pg.Pool,
    readonly owner: Ctx,
    private readonly accounts: Map<string, string>,
    private readonly parties: Map<string, string>,
  ) {}

  acc(code: string): string {
    const id = this.accounts.get(code);
    if (!id) throw new Error(`Няма сметка ${code}`);
    return id;
  }

  cp(key: string): string {
    const id = this.parties.get(key);
    if (!id) throw new Error(`Няма контрагент ${key}`);
    return id;
  }

  /** A posted entry, as the bank and the manual entries make it. */
  entry(date: string, description: string, lines: EntryLine[]): Promise<void> {
    const { owner } = this;
    return withTenant(this.app, owner, async (c) => {
      const p =
        (
          await c.query<{ id: string }>(
            'SELECT id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
            [date],
          )
        ).rows[0]?.id ?? none();
      const e =
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [owner.officeId, owner.companyId, p, date, description, owner.userId],
          )
        ).rows[0]?.id ?? none();
      let n = 0;
      for (const l of lines) {
        await c.query(
          `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount,
                                         counterparty_id, document_number, document_date,
                                         doc_currency, doc_amount, fx_rate)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            owner.officeId,
            owner.companyId,
            e,
            ++n,
            this.acc(l.code),
            l.side,
            l.amount,
            l.cp ? this.cp(l.cp) : null,
            l.doc ?? null,
            l.doc ? date : null,
            l.cur?.[0] ?? null,
            l.cur?.[1] ?? null,
            l.cur ? new Decimal(l.amount).div(l.cur[1]).toFixed(10) : null,
          ],
        );
      }
      await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [e]);
    });
  }

  /** A VAT document (invoice, debit or credit note); returns its id. */
  async doc(d: {
    direction: 'sale' | 'purchase';
    kind?: 'invoice' | 'debit_note' | 'credit_note';
    number: string;
    party: string;
    date: string;
    related?: string;
    /** First day of a later ledger month (ЗДДС чл. 72). */
    ledgerMonth?: string;
    lines: DocLine[];
  }): Promise<string> {
    const r = await postVatDocument(this.app, this.owner, {
      direction: d.direction,
      kind: d.kind ?? 'invoice',
      number: d.number,
      counterpartyId: this.cp(d.party),
      issueDate: d.date,
      taxEventDate: d.date,
      relatedId: d.related ?? null,
      ...(d.ledgerMonth ? { ledgerMonth: d.ledgerMonth } : {}),
      lines: d.lines.map((l) => ({
        accountId: this.acc(l.code),
        description: l.text,
        net: l.net,
        treatment: l.how,
        rateKey: NO_RATE.includes(l.how)
          ? null
          : ZERO.includes(l.how)
            ? 'vat_rate_zero'
            : l.rate === 'reduced_9' || l.how === 'domestic_9'
              ? 'vat_rate_reduced_9'
              : 'vat_rate_standard',
        vat: l.vat,
      })),
    });
    if (!r.ok) throw new Error(`${d.number}: ${r.problems.join(' ')}`);
    return r.documentId;
  }

  async cash(
    deskId: string,
    o: Omit<CashOrderInput, 'deskId' | 'confirmLimit' | 'documentDate' | 'counterpartyId'> & {
      party: string | null;
    },
  ): Promise<void> {
    const { party, ...rest } = o;
    must(
      'касов ордер',
      await postCashOrder(this.app, this.owner, {
        ...rest,
        deskId,
        counterpartyId: party ? this.cp(party) : null,
        documentDate: o.documentNumber ? o.orderDate : null,
        confirmLimit: false,
      }),
    );
  }

  async move(
    m: Partial<StockMovementInput> &
      Pick<StockMovementInput, 'date' | 'type' | 'lines' | 'warehouseId'>,
  ): Promise<void> {
    must(
      'складово движение',
      await postStockMovement(this.app, this.owner, {
        toWarehouseId: null,
        counterpartyId: null,
        documentType: null,
        documentNumber: null,
        documentDate: null,
        description: '',
        contraAccountId: null,
        ...m,
      }),
    );
  }

  /** The periods of the demo year, by month. */
  async periods(): Promise<Map<number, string>> {
    return withTenant(this.app, this.owner, async (c) => {
      const r = await c.query<{ id: string; month: number }>(
        `SELECT p.id, p.month FROM app.period p JOIN app.fiscal_year y ON y.id = p.fiscal_year_id
         WHERE y.year = $1`,
        [DEMO_YEAR],
      );
      return new Map(r.rows.map((p) => [p.month, p.id]));
    });
  }
}

/** A new company in the demo office with its chart, counterparties and SAF-T header. */
export async function newDemoCompany(
  app: pg.Pool,
  office: DemoOffice,
  spec: DemoCompanySpec,
): Promise<DemoCompany> {
  const companyId = await withTenant(app, office.base, async (c) => {
    const id =
      (await c.query<{ id: string }>('SELECT app.create_company($1) AS id', [spec.name])).rows[0]
        ?.id ?? none();
    for (const who of ['demo-chief', 'demo-accountant']) {
      const u = office.userOf(who);
      if (u) {
        await c.query('INSERT INTO app.company_access VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [
          office.base.officeId,
          u,
          id,
        ]);
      }
    }
    return id;
  });
  const owner: Ctx = { ...office.base, companyId };
  const accounts = new Map<string, string>();
  const parties = new Map<string, string>();
  await withTenant(app, owner, async (c) => {
    await c.query('UPDATE app.company SET eik = $2 WHERE id = $1', [companyId, spec.eik]);
    for (const [code, name, saft, type, byParty] of spec.accounts) {
      const id =
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty, needs_document)
             VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
            [owner.officeId, companyId, code, name, byParty],
          )
        ).rows[0]?.id ?? none();
      accounts.set(code, id);
      await setAccountSaft(c, id, saft, type);
    }
    let n = 0;
    for (const [key, name, eik, vat, country, city] of spec.parties) {
      const id =
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.counterparty (office_id, company_id, name, eik, vat_number, country, address)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
            [owner.officeId, companyId, name, eik, vat, country, `ул. Примерна ${++n}`],
          )
        ).rows[0]?.id ?? none();
      parties.set(key, id);
      await setCounterpartySaft(c, id, city, false);
    }
    await saveSaftCompanyProfile(c, {
      ...spec.address,
      contactFirstName: 'Демо',
      contactLastName: 'Управител',
      contactPhone: '0888000000',
      contactEmail: 'demo-owner@kantora.test',
      groupStatus: '5',
      parentNameBg: null,
      parentEikBg: null,
      parentNameForeign: null,
      parentNameForeignLatin: null,
      parentCountry: null,
    });
  });
  await saveCompanyVatNumber(app, owner, `BG${spec.eik}`);
  return new DemoCompany(app, owner, accounts, parties);
}

/**
 * The four files of a demo company (November, December, annual, on request for
 * November–December): each checked in the program and kept in its history, the monthly ones
 * reconciled with the books; any finding or difference stops the seed. Returns one line per file.
 */
export async function writeDemoFiles(
  app: pg.Pool,
  owner: Ctx,
  keys: FieldKeys,
  out: string,
): Promise<string[]> {
  mkdirSync(out, { recursive: true });
  const common = { keys, companyId: owner.companyId, software: SOFTWARE };
  type Gen = (
    write: (s: string) => void,
  ) => Promise<
    | { ok: true; summary: { fileName: string; version: string } }
    | { ok: false; issues: SaftIssue[] }
  >;
  const snap = <T>(f: (c: PoolClient) => Promise<T>) =>
    withTenant(app, owner, f, { snapshot: true });
  const files: {
    kind: SaftLogKind;
    code: SaftFileKind;
    from: string;
    to: string;
    month?: number;
    gen: Gen;
  }[] = [
    ...[11, 12].map((month) => ({
      kind: 'monthly' as const,
      code: 'M' as const,
      from: day(month, 1),
      to: day(month, month === 11 ? 30 : 31),
      month,
      gen: ((write) =>
        snap((c) => writeSaftMonthly(c, { ...common, year: DEMO_YEAR, month, write }))) as Gen,
    })),
    {
      kind: 'annual',
      code: 'A',
      from: day(1, 1),
      to: day(12, 31),
      gen: (write) => snap((c) => writeSaftAnnual(c, { ...common, year: DEMO_YEAR, write })),
    },
    {
      kind: 'ondemand',
      code: 'D',
      from: day(11, 1),
      to: day(12, 31),
      gen: (write) =>
        snap((c) => writeSaftOnDemand(c, { ...common, from: day(11, 1), to: day(12, 31), write })),
    },
  ];
  const report: string[] = [];
  for (const f of files) {
    let xml = '';
    const r = await f.gen((s) => {
      xml += s;
    });
    if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
    const { fileName, version } = r.summary;
    const bytes = Buffer.byteLength(xml, 'utf8');
    const sha256 = createHash('sha256').update(xml, 'utf8').digest('hex');
    const found = await withTenant(app, owner, (c) =>
      checkSaftXml(c, { xml, version, kind: f.code }),
    );
    expect(found.issues, fileName).toEqual([]);
    if (f.month) {
      const parsed = parseXml(xml);
      if (!parsed.ok) throw new Error(parsed.error);
      const periodId = await withTenant(
        app,
        owner,
        async (c) =>
          (
            await c.query<{ id: string }>(
              'SELECT id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
              [f.from],
            )
          ).rows[0]?.id ?? none(),
      );
      const books = await saftMonthlyBooks(app, owner, periodId, f.month);
      expect(saftReconcileMonthly(saftFigures(parsed.root), books), fileName).toEqual([]);
    }
    writeFileSync(join(out, fileName), xml, 'utf8');
    await withTenant(app, owner, (c) =>
      logSaftFile(c, {
        action: 'check',
        kind: f.kind,
        from: f.from,
        to: f.to,
        version,
        fileName,
        bytes,
        sha256,
        findings: 0,
      }),
    );
    report.push(`${fileName}  ${new Decimal(bytes).div(1024).toFixed(1)} KB  SHA-256 ${sha256}`);
  }
  return report;
}
