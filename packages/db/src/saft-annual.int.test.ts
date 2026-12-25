/**
 * The SAF-T annual file (phase 8 step 6, ADR-0058) on the fixture of the asset register
 * (asset-reports.int.test.ts): an asset taken over from 2025, one bought in 2026 and one
 * scrapped in 2026. The file is refused while the header data or the SAF-T codes are
 * missing; then its totals equal the register, the turnover of 603 and the tax year.
 * Names and numbers are fictitious. Set SAFT_OUT to a path to keep the file (XSD check).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import Decimal from 'decimal.js';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAssetGroup, saveAssetSettings } from './assets';
import { assetRegister, assetTaxYear } from './asset-reports';
import { importFixedAssets } from './asset-import';
import { createBankAccount } from './bank-accounts';
import { postDepreciation } from './depreciation';
import { disposeAsset } from './disposals';
import { parseFieldKeys } from './field-crypto';
import { createFixedAsset } from './fixed-assets';
import { writeSaftAnnual } from './saft-annual';
import { checkSaftFile } from './saft-check';
import { setAccountSaft } from './saft-mapping';
import { saveSaftCompanyProfile } from './saft-monthly';
import { withTenant, withUser, type TenantContext } from './tenant';

const key = () => randomBytes(32).toString('base64');
const keys = parseFieldKeys(`v1:${key()}`, 'v1', key());
const EIK = `9999${String(Date.now()).slice(-5)}`;
const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};
const SOFTWARE = { company: 'Тест', id: 'kantora', version: '1.0' };

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
let other: Ctx;
const acc: Record<string, string> = {};
async function company(name: string): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Амортизации') AS id`)).rows[0]!
        .id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company($1) AS id`, [name])).rows[0]!.id,
  );
  const ctx = { userId, officeId, companyId };
  // Books for 2025 (leva) and 2026 (euro), whatever year the company was created in.
  await withTenant(app, ctx, async (c) => {
    for (;;) {
      const y = (
        await c.query<{ min: number; max: number }>(
          'SELECT min(year) AS min, max(year) AS max FROM app.fiscal_year',
        )
      ).rows[0]!;
      if (y.min > 2025) await c.query('SELECT app.add_fiscal_year($1)', [y.min - 1]);
      else if (y.max < 2026) await c.query('SELECT app.add_fiscal_year($1)', [y.max + 1]);
      else break;
    }
  });
  return ctx;
}

async function period(ctx: Ctx, year: number, month: number): Promise<string> {
  return withTenant(
    app,
    ctx,
    async (c) =>
      (
        await c.query<{ id: string }>(
          `SELECT p.id FROM app.period p JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id
           WHERE fy.year = $1 AND p.month = $2`,
          [year, month],
        )
      ).rows[0]!.id,
  );
}

/** Posts an entry of lines [code, side, amount] on a date. */
async function post(date: string, lines: [string, 'D' | 'C', string][]) {
  await withTenant(app, owner, async (c) => {
    const p = (
      await c.query<{ id: string }>(
        'SELECT id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
        [date],
      )
    ).rows[0]!.id;
    const e = (
      await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, $4, 'Тест', $5) RETURNING id`,
        [owner.officeId, owner.companyId, p, date, owner.userId],
      )
    ).rows[0]!.id;
    let n = 0;
    for (const [code, side, amount] of lines) {
      await c.query(
        `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [owner.officeId, owner.companyId, e, ++n, acc[code], side, amount],
      );
    }
    await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [e]);
  });
}

let scrapped: string;

beforeAll(async () => {
  owner = await company('SAF-T годишен ООД');
  other = await company('Чужда фирма');
  await withTenant(app, owner, async (c) => {
    for (const code of ['101', '204', '2414', '401', '503', '603', '699']) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`],
        )
      ).rows[0]!.id;
    }
  });
  const g = await createAssetGroup(app, owner, {
    name: 'Компютри',
    kind: 'tangible',
    assetAccountId: acc['204']!,
    depreciationAccountId: acc['2414']!,
    expenseAccountId: acc['603']!,
    taxCategory: 4,
    usefulLifeMonths: 36,
  });
  if (!g.ok) throw new Error('group');
  await saveAssetSettings(app, owner, {
    materialityThreshold: null,
    taxStart: 'next_month',
    disposalAccountId: acc['699']!,
  });
  const base = {
    groupId: g.id,
    residualValue: '0',
    taxCategory: 4 as const,
    taxBasis: 'standard' as const,
    taxRate: null,
    document: null,
    counterpartyId: null,
  };
  // Taken over: 12 000 лв., 6000 лв. charged by 31.12.2025; in 2026 the opening balances
  // in euro (each value converted): 6135,50 and 3067,75.
  const imp = await importFixedAssets(
    app,
    owner,
    [
      {
        row: 2,
        inventoryNo: '1',
        name: 'Сървър',
        group: 'Компютри',
        acquisitionDate: '2023-01-05',
        putInUseDate: '2023-01-10',
        cost: '12000.00',
        residualValue: '0.00',
        usefulLifeMonths: 60,
        taxCategory: 'group',
        taxRate: '10',
        document: null,
        accumulated: '6000.00',
        taxAccumulated: '3500.00',
      },
    ],
    { openingDate: '2025-12-31', commit: true },
  );
  if (!imp.ok) throw new Error('import');
  await post('2026-01-01', [
    ['204', 'D', '6135.50'],
    ['2414', 'C', '3067.75'],
    ['101', 'C', '3067.75'],
  ]);
  // Bought: a laptop for 1200 € (33,33 € a month from April) and a printer for 600 €
  // (50 € a month from March), scrapped on 15.06.2026.
  const laptop = await createFixedAsset(app, owner, {
    ...base,
    inventoryNo: '2',
    name: 'Лаптоп',
    acquisitionDate: '2026-03-10',
    putInUseDate: '2026-03-15',
    cost: '1200.00',
    usefulLifeMonths: 36,
  });
  const printer = await createFixedAsset(app, owner, {
    ...base,
    inventoryNo: '3',
    name: 'Принтер',
    acquisitionDate: '2026-02-01',
    putInUseDate: '2026-02-05',
    cost: '600.00',
    usefulLifeMonths: 12,
  });
  if (!laptop.ok || !printer.ok) throw new Error('assets');
  scrapped = printer.id;
  await post('2026-02-01', [
    ['204', 'D', '600.00'],
    ['401', 'C', '600.00'],
  ]);
  await post('2026-03-10', [
    ['204', 'D', '1200.00'],
    ['401', 'C', '1200.00'],
  ]);
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

async function file(ctx: Ctx = owner) {
  let xml = '';
  const r = await withTenant(
    app,
    ctx,
    (c) =>
      writeSaftAnnual(c, {
        year: 2026,
        keys,
        companyId: ctx.companyId,
        software: SOFTWARE,
        write: (s) => {
          xml += s;
        },
      }),
    { snapshot: true },
  );
  return { r, xml };
}

const all = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<nsSAFT:${tag}>([^<]*)</nsSAFT:${tag}>`, 'g'))].map((m) => m[1]);
const sum = (xs: (string | undefined)[]) =>
  xs.reduce((s, x) => s.plus(x ?? '0'), new Decimal(0)).toFixed(2);

describe('the SAF-T annual file (ADR-0058)', () => {
  it('is refused while the header data and the SAF-T codes are missing', async () => {
    const { r, xml } = await file();
    expect(xml).toBe('');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect([...new Set(r.issues.map((i) => i.code))]).toEqual([
      'company_eik',
      'company_profile',
      'company_bank',
      'asset_account',
    ]);
  });

  it('reconciles with the register, the turnover of 603 and the tax year', async () => {
    await disposeAsset(app, owner, scrapped, {
      kind: 'scrap',
      date: '2026-06-15',
      accountId: null,
      document: 'Протокол 1',
    });
    for (const month of [6, 7]) {
      expect(await postDepreciation(app, owner, await period(owner, 2026, month))).toMatchObject({
        ok: true,
      });
    }
    await withTenant(app, owner, async (c) => {
      await c.query('UPDATE app.company SET eik = $2 WHERE id = $1', [owner.companyId, EIK]);
      await saveSaftCompanyProfile(c, {
        street: 'ул. Тестова',
        number: '1',
        city: 'София',
        postalCode: '1000',
        region: 'BG-22',
        contactFirstName: 'Мария',
        contactLastName: 'Тестова',
        contactPhone: '0888000000',
        contactEmail: 'test@test.local',
        groupStatus: '5',
        parentNameBg: null,
        parentEikBg: null,
        parentNameForeign: null,
        parentNameForeignLatin: null,
        parentCountry: null,
      });
      for (const [code, saft, type] of [
        ['204', '204', 'Active'],
        ['2414', '241', 'Passive'],
        ['503', '503', 'Active'],
      ] as const) {
        await setAccountSaft(c, acc[code]!, saft, type);
      }
    });
    const bank = await createBankAccount(app, owner, keys, {
      name: 'Основна',
      bankName: 'Тестова банка',
      iban: iban('TEST00000000000001'),
      currency: 'EUR',
      accountId: acc['503']!,
    });
    if (!bank.ok) throw new Error(bank.error);

    const { r, xml } = await file();
    if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
    if (process.env.SAFT_OUT) writeFileSync(process.env.SAFT_OUT, xml, 'utf8');
    expect(r.summary.fileName).toBe(`${EIK}_2026.xml`);
    expect(xml).toContain('<nsSAFT:HeaderComment>A</nsSAFT:HeaderComment>');
    expect(xml).toContain('<nsSAFT:SelectionStartDate>2026-01-01</nsSAFT:SelectionStartDate>');

    // Every asset of the year, the scrapped one included.
    expect(all(xml, 'AssetID').slice(0, 3)).toEqual(['1', '2', '3']);
    expect(r.summary.assets).toBe(3);

    // The register at 31.12: cost, accumulated depreciation, book value.
    const dec = await assetRegister(app, owner, await period(owner, 2026, 12));
    expect(r.summary.costEnd).toBe(dec?.total.cost);
    expect(r.summary.accumulated).toBe(dec?.total.accumulated);
    expect(sum(all(xml, 'AcquisitionAndProductionCostsEnd'))).toBe(dec?.total.cost);
    expect(sum(all(xml, 'BookValueEnd'))).toBe(dec?.total.bookValue);

    // Depreciation of the year = the 603 turnover = the tax-year report's accounting column.
    const y = await assetTaxYear(app, owner, await period(owner, 2026, 12));
    expect(r.summary.depreciation).toBe(y?.total.accounting);
    expect(r.summary.taxDepreciation).toBe(y?.total.tax);

    // Per asset (QA III.2): begin + additions − disposals = end; book value roll-forward.
    const asset = (id: string) => {
      const block = xml.split('<nsSAFT:Asset>').find((b) => b.includes(`<nsSAFT:AssetID>${id}<`));
      const v = (t: string) => all(block ?? '', t)[0];
      return {
        begin: v('AcquisitionAndProductionCostsBegin'),
        addition: v('AssetAddition'),
        disposal: v('AssetDisposal'),
        end: v('AcquisitionAndProductionCostsEnd'),
        bookBegin: v('BookValueBegin'),
        dep: v('DepreciationForPeriod'),
        bookEnd: v('BookValueEnd'),
        category: v('CategoryTaxDepreciable'),
        writeOffAcc: v('MonthWriteOffAccounting'),
        supplierId: v('SupplierID'),
      };
    };
    // Taken over: 6135,50 €, 3067,75 € charged by 31.12.2025; 7 months × 122,71 € in 2026.
    expect(asset('1')).toMatchObject({
      begin: '6135.50',
      addition: '0.00',
      end: '6135.50',
      bookBegin: '3067.75',
      dep: '858.97',
      bookEnd: '2208.78',
      category: '4',
      // No supplier on record: the filer's own data (MF.A.5 note).
      supplierId: `10${EIK}`,
    });
    // Bought in 2026: the cost is the addition and the opening book value.
    expect(asset('2')).toMatchObject({ begin: '0.00', addition: '1200.00', bookBegin: '1200.00' });
    // Scrapped in June: the historical cost written off, nothing at the end.
    expect(asset('3')).toMatchObject({
      addition: '600.00',
      disposal: '600.00',
      end: '0.00',
      bookEnd: '0.00',
      writeOffAcc: '6',
    });

    // Movements: two acquisitions, one scrap, the accruals per asset and month.
    const types = all(xml, 'AssetTransactionType');
    expect(types.filter((t) => t === '10')).toHaveLength(2);
    expect(types.filter((t) => t === '50')).toHaveLength(1);
    expect(all(xml, 'NumberOfAssetTransactions')[0]).toBe(String(types.length));
    // The depreciation movements add up to the depreciation of the year.
    const amounts = all(xml, 'AssetTransactionAmount');
    expect(sum(types.map((t, i) => (t === '30' ? amounts[i] : '0')))).toBe(r.summary.depreciation);
    // Book values after each movement never go negative; the scrap writes off the book value
    // after the June accrual that charged the printer up to the write-off (600 − 200).
    expect(all(xml, 'BookValueOnTransaction').every((v) => !v?.startsWith('-'))).toBe(true);
    const scrap = types.indexOf('50');
    expect(amounts[scrap]).toBe('400.00');
    // The acquisitions point at their purchase entries (SD.AT.9), found by date and amount.
    const ids = all(xml, 'TransactionID');
    expect(types.map((t, i) => (t === '10' ? ids[i] : null)).filter((x) => x === '0')).toEqual([]);
  });

  it('passes the XSD and the business rules in the program (ADR-0060)', async () => {
    const r = await withTenant(
      app,
      owner,
      (c) =>
        checkSaftFile(c, {
          kind: 'annual',
          year: 2026,
          keys,
          companyId: owner.companyId,
          software: SOFTWARE,
        }),
      { snapshot: true },
    );
    if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
    expect(r.issues).toEqual([]);
  });

  it('is isolated: another company sees no assets of this one', async () => {
    const { r } = await file(other);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    // Refused for its own header data only: none of the owner's assets is visible to it.
    expect(r.issues.map((i) => i.code)).not.toContain('asset_account');
    const seen = await withTenant(app, other, (c) => c.query('SELECT 1 FROM app.fixed_asset'));
    expect(seen.rowCount).toBe(0);
  });
});
