import {
  CHARGE_BASIS_GROUND,
  isAcquisition,
  needsQuantity,
  protocolPostingLines,
  protocolProblems,
  VIES_COUNTRIES,
  type ProtocolPostingLine,
  type VatChargeBasis,
  type VatLine,
  type VatTreatment,
} from '@kantora/domain';
import type { Pool, PoolClient } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';
import { databaseProblems, loadCompanyVatNumber, loadVatSettings, vatRates } from './vat';

/**
 * Protocols by чл. 117 ЗДДС (ADR-0064). One transaction posts the protocol with its two
 * entries: the supply (Дт the lines, Кт the supplier, net) on the tax event date, and the
 * self-charged VAT on the protocol date (or, when issued late, on the date the tax became
 * chargeable). The database gives the number, the chargeable date and the month.
 */
export type VatProtocolInput = {
  basis: VatChargeBasis;
  /** чл. 117, ал. 4: the first protocol whose base changes, and the direction. */
  change: { originalId: string; decrease: boolean } | null;
  issueDate: string;
  /** For a change: the date of the circumstance (чл. 117, ал. 5). */
  taxEventDate: string;
  counterpartyId: string;
  supplierDocNumber: string | null;
  supplierDocDate: string | null;
  supplierDocAdvance: boolean;
  /** Empty = the default text of the ground; for a change it is the reason, required. */
  ground: string;
  goodsDescription?: string;
  /** A later month for the tax credit (чл. 72, ал. 1); default the month of the charge. */
  creditMonth?: string;
  lines: {
    accountId: string;
    description: string;
    quantity: string | null;
    unit: string | null;
    net: string;
    treatment: VatTreatment;
    rateKey: string;
    vat: string;
  }[];
};
export type VatProtocolResult =
  | {
      ok: true;
      documentId: string;
      number: string;
      chargeMonth: string;
      entryNumber: number;
      chargeEntryNumber: number | null;
    }
  | { ok: false; problems: string[] };

type Doc = { number: string; date: string };

async function periodOf(c: PoolClient, date: string): Promise<string | null> {
  const r = await c.query<{ id: string }>(
    'SELECT id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
    [date],
  );
  return r.rows[0]?.id ?? null;
}

async function postEntry(
  c: PoolClient,
  tenant: ReportTenant,
  e: {
    periodId: string;
    date: string;
    description: string;
    counterpartyId: string;
    protocol: Doc;
    supplier: Doc;
    lines: ProtocolPostingLine[];
  },
): Promise<{ id: string; number: number }> {
  const entry = await c.query<{ id: string }>(
    `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [tenant.officeId, tenant.companyId, e.periodId, e.date, e.description, tenant.userId],
  );
  const id = entry.rows[0]?.id;
  if (!id) throw new Error('journal_entry insert returned no id');
  let n = 0;
  for (const l of e.lines) {
    const doc =
      l.document === 'supplier' ? e.supplier : l.document === 'protocol' ? e.protocol : null;
    await c.query(
      `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount, description,
                                     counterparty_id, document_number, document_date, quantity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        tenant.officeId,
        tenant.companyId,
        id,
        ++n,
        l.accountId,
        l.side,
        l.amount,
        l.description,
        doc ? e.counterpartyId : null,
        doc?.number ?? null,
        doc?.date ?? null,
        l.quantity ?? null,
      ],
    );
  }
  const posted = await c.query<{ number: number }>(
    `UPDATE app.journal_entry SET status = 'posted' WHERE id = $1 RETURNING number`,
    [id],
  );
  return { id, number: posted.rows[0]?.number ?? 0 };
}

/** Saves the protocol and posts it with its entries, or changes nothing. */
export async function postVatProtocol(
  pool: Pool,
  tenant: ReportTenant,
  input: VatProtocolInput,
): Promise<VatProtocolResult> {
  try {
    return await withTenant(pool, tenant, async (c): Promise<VatProtocolResult> => {
      const settings = await loadVatSettings(c);
      const rates = new Map((await vatRates(c, input.taxEventDate)).map((r) => [r.key, r.percent]));
      const accounts = new Map(
        (
          await c.query<{ id: string; code: string; quantity_unit: string | null }>(
            'SELECT id, code, quantity_unit FROM app.account WHERE id = ANY($1)',
            [input.lines.map((l) => l.accountId)],
          )
        ).rows.map((a) => [a.id, a]),
      );
      const problems: string[] = [];
      if (!(await loadCompanyVatNumber(c, tenant.companyId))) {
        problems.push(
          'Фирмата няма ДДС номер (Настройки на ДДС), а протоколът го съдържа (чл. 117, ал. 2, т. 2).',
        );
      }
      const supplier = (
        await c.query<{ vat_number: string | null; eik: string | null; country: string }>(
          'SELECT vat_number, eik, country FROM app.counterparty WHERE id = $1',
          [input.counterpartyId],
        )
      ).rows[0];
      if (!supplier) return { ok: false, problems: ['Изберете доставчик.'] };
      const prefix = supplier.vat_number?.slice(0, 2) ?? '';
      if (
        isAcquisition(input.basis) &&
        (prefix === 'BG' || !(VIES_COUNTRIES as readonly string[]).includes(prefix))
      ) {
        problems.push('При ВОП доставчикът трябва да има ДДС номер от друга държава от ЕС.');
      }
      if (
        input.basis === 'annex2_part2' &&
        !input.change &&
        (!supplier.eik || !input.supplierDocNumber)
      ) {
        problems.push(
          'За стоки по част втора протоколът съдържа ЕИК на доставчика и номер и дата на фактурата (чл. 117, ал. 2, т. 10).',
        );
      }
      if (input.basis === 'foreign_supplier' && (supplier.country === 'BG' || prefix === 'BG')) {
        problems.push(
          'По чл. 82, ал. 2 доставчикът не е установен в България: проверете държавата му.',
        );
      }

      const lines: (VatLine & {
        treatment: VatTreatment;
        quantity: string | null;
        unit: string | null;
      })[] = input.lines.map((l, i) => {
        const percent = rates.get(l.rateKey);
        if (percent === undefined) {
          problems.push(
            `Ред ${i + 1}: няма проверена ставка към ${input.taxEventDate.split('-').reverse().join('.')}.`,
          );
        }
        const account = accounts.get(l.accountId);
        if (!account) problems.push(`Ред ${i + 1}: изберете сметка.`);
        if (!l.description.trim())
          problems.push(`Ред ${i + 1}: опишете стоката или услугата (чл. 117, ал. 2, т. 3).`);
        const quantity = l.quantity?.trim() || null;
        const unit = l.unit?.trim() || null;
        if ((quantity === null) !== (unit === null)) {
          problems.push(`Ред ${i + 1}: количеството и мярката вървят заедно.`);
        } else if (!input.change && needsQuantity(input.basis) && !quantity) {
          problems.push(
            `Ред ${i + 1}: за стоки протоколът съдържа количество (чл. 117, ал. 2, т. 3).`,
          );
        }
        // The account's quantities are in one unit (ADR-0066).
        if (account?.quantity_unit && unit && unit !== account.quantity_unit) {
          problems.push(
            `Ред ${i + 1}: сметка ${account.code} води количества в „${account.quantity_unit}“, а мярката е „${unit}“.`,
          );
        }
        return {
          accountId: l.accountId,
          accountCode: account?.code ?? '',
          description: l.description.trim(),
          net: l.net,
          rateKey: l.rateKey,
          ratePercent: percent ?? '0',
          vat: l.vat,
          treatment: l.treatment,
          quantity,
          unit,
        };
      });
      if ((input.supplierDocNumber === null) !== (input.supplierDocDate === null)) {
        problems.push('Фактурата на доставчика се посочва с номер и дата.');
      }
      if (input.change && !input.ground.trim()) {
        problems.push('Посочете основанието за новия протокол (чл. 117, ал. 4, т. 2).');
      }
      if (problems.length) return { ok: false, problems };
      problems.push(...protocolProblems(input.basis, lines, settings).map((p) => p.message));
      if (problems.length) return { ok: false, problems };

      if (!input.change && input.supplierDocNumber) {
        const dup = await c.query<{ number: string }>(
          `SELECT d.number FROM app.vat_document d
           WHERE d.kind = 'protocol' AND d.related_id IS NULL AND d.counterparty_id = $1
             AND d.supplier_doc_number = $2 AND d.supplier_doc_date = $3 AND d.charge_basis = $4
             AND NOT EXISTS (SELECT 1 FROM app.vat_protocol_annulment a WHERE a.document_id = d.id)`,
          [
            input.counterpartyId,
            input.supplierDocNumber.trim(),
            input.supplierDocDate,
            input.basis,
          ],
        );
        if (dup.rows[0]) {
          return {
            ok: false,
            problems: [`За тази фактура вече има протокол № ${dup.rows[0].number}.`],
          };
        }
      }

      const supplyPeriod = await periodOf(c, input.taxEventDate);
      if (!supplyPeriod)
        return { ok: false, problems: ['За датата на данъчното събитие фирмата няма период.'] };

      const d = (
        await c.query<{
          id: string;
          number: string;
          chargeable_date: string;
          charge_month: string;
          late: boolean;
        }>(
          `INSERT INTO app.vat_document (office_id, company_id, direction, kind, number, issue_date, tax_event_date,
                                         counterparty_id, related_id, ledger_month, goods_description, charge_basis,
                                         charge_ground, supplier_doc_number, supplier_doc_date, supplier_doc_advance)
           VALUES ($1, $2, 'purchase', $3, '-', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           RETURNING id, number, to_char(chargeable_date, 'YYYY-MM-DD') AS chargeable_date,
                     to_char(charge_month, 'YYYY-MM-DD') AS charge_month,
                     charge_month <> date_trunc('month', issue_date)::date AS late`,
          [
            tenant.officeId,
            tenant.companyId,
            input.change?.decrease ? 'protocol_decrease' : 'protocol',
            input.issueDate,
            input.taxEventDate,
            input.counterpartyId,
            input.change?.originalId ?? null,
            input.creditMonth ?? null,
            (input.goodsDescription?.trim() || lines[0]?.description || '').slice(0, 200),
            input.basis,
            input.ground.trim() || CHARGE_BASIS_GROUND[input.basis],
            input.supplierDocNumber?.trim() ?? null,
            input.supplierDocDate,
            input.supplierDocAdvance,
          ],
        )
      ).rows[0];
      if (!d) throw new Error('vat_document insert returned no row');
      let n = 0;
      for (const l of lines) {
        await c.query(
          `INSERT INTO app.vat_document_line (office_id, company_id, document_id, line_no, account_id, description,
                                              net_amount, treatment, rate_key, rate_percent, vat_amount, quantity, unit)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            tenant.officeId,
            tenant.companyId,
            d.id,
            ++n,
            l.accountId,
            l.description,
            l.net,
            l.treatment,
            l.rateKey,
            l.ratePercent,
            l.vat,
            l.quantity,
            l.unit,
          ],
        );
      }

      const protocol: Doc = { number: d.number, date: input.issueDate };
      const supplierDoc: Doc =
        input.supplierDocNumber && input.supplierDocDate
          ? { number: input.supplierDocNumber.trim(), date: input.supplierDocDate }
          : protocol;
      const posting = protocolPostingLines(
        input.change?.decrease ?? false,
        lines.map((l) => ({
          ...l,
          quantity: accounts.get(l.accountId)?.quantity_unit ? l.quantity : null,
        })),
        settings,
      );
      const common = { counterpartyId: input.counterpartyId, protocol, supplier: supplierDoc };
      const supply = await postEntry(c, tenant, {
        ...common,
        periodId: supplyPeriod,
        date: input.taxEventDate,
        description: `Доставка по протокол № ${d.number}`,
        lines: posting.supply,
      });
      let charge: { id: string; number: number } | null = null;
      if (posting.charge.length) {
        const date = d.late ? d.chargeable_date : input.issueDate;
        const periodId = await periodOf(c, date);
        // Thrown, not returned: the number already taken must go back with the transaction.
        if (!periodId) throw new NoPeriod(date);
        charge = await postEntry(c, tenant, {
          ...common,
          periodId,
          date,
          description: `ДДС по протокол № ${d.number} (чл. 117)`,
          lines: posting.charge,
        });
      }
      await c.query(
        `UPDATE app.vat_document SET status = 'posted', entry_id = $2, charge_entry_id = $3 WHERE id = $1`,
        [d.id, supply.id, charge?.id ?? null],
      );
      return {
        ok: true,
        documentId: d.id,
        number: d.number,
        chargeMonth: d.charge_month,
        entryNumber: supply.number,
        chargeEntryNumber: charge?.number ?? null,
      };
    });
  } catch (err) {
    if (err instanceof NoPeriod) return { ok: false, problems: [err.message] };
    return { ok: false, problems: databaseProblems(err) };
  }
}

class NoPeriod extends Error {
  constructor(date: string) {
    super(
      `Фирмата няма период за ${date.split('-').reverse().join('.')}, когато се начислява данъкът.`,
    );
  }
}

/**
 * Annuls a wrong protocol (чл. 117а): reverses its entries and records the reason. In the
 * month of issue the ledgers show zeros; later, the opposite sign in the month of annulment.
 */
export async function annulVatProtocol(
  pool: Pool,
  tenant: ReportTenant,
  p: { documentId: string; annulledOn: string; reason: string },
): Promise<{ ok: true } | { ok: false; problems: string[] }> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const d = (
        await c.query<{
          number: string;
          entry_id: string;
          charge_entry_id: string | null;
          charge_date: string | null;
          same_month: boolean;
        }>(
          `SELECT d.number, d.entry_id, d.charge_entry_id, to_char(e.entry_date, 'YYYY-MM-DD') AS charge_date,
                  date_trunc('month', d.issue_date) = date_trunc('month', $2::date) AS same_month
           FROM app.vat_document d LEFT JOIN app.journal_entry e ON e.id = d.charge_entry_id
           WHERE d.id = $1 AND d.status = 'posted' AND d.charge_basis IS NOT NULL`,
          [p.documentId, p.annulledOn],
        )
      ).rows[0];
      if (!d) return { ok: false, problems: ['Протоколът не е намерен.'] };
      const reverse = async (entryId: string, date: string) =>
        (
          await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2, $3) AS id', [
            entryId,
            date,
            `Анулиране на протокол № ${d.number}`,
          ])
        ).rows[0]?.id;
      const reversal = await reverse(d.entry_id, p.annulledOn);
      // The charge is undone in the month whose ledger shows the zeros (or the minus).
      const chargeReversal = d.charge_entry_id
        ? await reverse(
            d.charge_entry_id,
            d.same_month && d.charge_date?.slice(0, 7) !== p.annulledOn.slice(0, 7)
              ? (d.charge_date ?? p.annulledOn)
              : p.annulledOn,
          )
        : null;
      await c.query(
        `INSERT INTO app.vat_protocol_annulment (office_id, company_id, document_id, annulled_on, reason,
                                                 same_period, ledger_month, reversal_id, charge_reversal_id)
         VALUES ($1, $2, $3, $4, $5, false, date_trunc('month', $4::date)::date, $6, $7)`,
        [
          tenant.officeId,
          tenant.companyId,
          p.documentId,
          p.annulledOn,
          p.reason.trim(),
          reversal,
          chargeReversal,
        ],
      );
      return { ok: true };
    });
  } catch (err) {
    return { ok: false, problems: databaseProblems(err) };
  }
}

export type VatProtocolDocument = {
  id: string;
  number: string;
  decrease: boolean;
  basis: VatChargeBasis;
  ground: string;
  issueDate: string;
  taxEventDate: string;
  chargeableDate: string;
  chargeMonth: string;
  creditMonth: string;
  currency: string;
  company: { name: string; vatNumber: string | null };
  supplier: { name: string; vatNumber: string | null; eik: string | null; country: string };
  supplierDoc: Doc | null;
  original: Doc | null;
  annulled: { on: string; reason: string } | null;
  entries: { id: string; number: number; label: string }[];
  lines: {
    description: string;
    quantity: string | null;
    unit: string | null;
    net: string;
    ratePercent: string;
    vat: string;
    treatment: VatTreatment;
  }[];
};

/** Everything чл. 117, ал. 2 and ал. 4 require on the paper. */
export async function vatProtocolDocument(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
): Promise<VatProtocolDocument | null> {
  return withTenant(pool, tenant, async (c) => {
    const d = (
      await c.query<{
        id: string;
        number: string;
        decrease: boolean;
        charge_basis: VatChargeBasis;
        charge_ground: string;
        issue_date: string;
        tax_event_date: string;
        chargeable_date: string;
        charge_month: string;
        ledger_month: string;
        currency: string;
        company_name: string;
        company_vat: string | null;
        cp_name: string;
        cp_vat: string | null;
        cp_eik: string | null;
        cp_country: string;
        supplier_doc_number: string | null;
        supplier_doc_date: string | null;
        orig_number: string | null;
        orig_date: string | null;
        annulled_on: string | null;
        reason: string | null;
        entries: { id: string; number: number; label: string }[];
      }>(
        `SELECT d.id, d.number, d.kind = 'protocol_decrease' AS decrease, d.charge_basis, d.charge_ground,
                to_char(d.issue_date, 'YYYY-MM-DD') AS issue_date,
                to_char(d.tax_event_date, 'YYYY-MM-DD') AS tax_event_date,
                to_char(d.chargeable_date, 'YYYY-MM-DD') AS chargeable_date,
                to_char(d.charge_month, 'YYYY-MM-DD') AS charge_month,
                to_char(d.ledger_month, 'YYYY-MM-DD') AS ledger_month,
                (SELECT fy.ledger_currency FROM app.fiscal_year fy
                 WHERE fy.company_id = d.company_id AND d.tax_event_date BETWEEN fy.start_date AND fy.end_date) AS currency,
                co.name AS company_name, co.vat_number AS company_vat,
                cp.name AS cp_name, cp.vat_number AS cp_vat, cp.eik AS cp_eik, cp.country AS cp_country,
                d.supplier_doc_number, to_char(d.supplier_doc_date, 'YYYY-MM-DD') AS supplier_doc_date,
                o.number AS orig_number, to_char(o.issue_date, 'YYYY-MM-DD') AS orig_date,
                to_char(a.annulled_on, 'YYYY-MM-DD') AS annulled_on, a.reason,
                (SELECT json_agg(json_build_object('id', e.id, 'number', e.number, 'label', x.label) ORDER BY x.pos)
                 FROM (VALUES (1, d.entry_id, 'доставка'), (2, d.charge_entry_id, 'ДДС'),
                              (3, a.reversal_id, 'сторно на доставката'),
                              (4, a.charge_reversal_id, 'сторно на ДДС')) AS x (pos, entry_id, label)
                 JOIN app.journal_entry e ON e.id = x.entry_id) AS entries
         FROM app.vat_document d
         JOIN app.company co ON co.id = d.company_id
         JOIN app.counterparty cp ON cp.id = d.counterparty_id
         LEFT JOIN app.vat_document o ON o.id = d.related_id
         LEFT JOIN app.vat_protocol_annulment a ON a.document_id = d.id
         WHERE d.id = $1 AND d.status = 'posted' AND d.charge_basis IS NOT NULL`,
        [id],
      )
    ).rows[0];
    if (!d) return null;
    const lines = await c.query<{
      description: string;
      quantity: string | null;
      unit: string | null;
      net: string;
      rate: string;
      vat: string;
      treatment: VatTreatment;
    }>(
      `SELECT description, trim_scale(quantity)::text AS quantity, unit, net_amount::text AS net,
              trim_scale(rate_percent)::text AS rate, vat_amount::text AS vat, treatment
       FROM app.vat_document_line WHERE document_id = $1 ORDER BY line_no`,
      [id],
    );
    const doc = (number: string | null, date: string | null) =>
      number && date ? { number, date } : null;
    return {
      id: d.id,
      number: d.number,
      decrease: d.decrease,
      basis: d.charge_basis,
      ground: d.charge_ground,
      issueDate: d.issue_date,
      taxEventDate: d.tax_event_date,
      chargeableDate: d.chargeable_date,
      chargeMonth: d.charge_month,
      creditMonth: d.ledger_month,
      currency: d.currency,
      company: { name: d.company_name, vatNumber: d.company_vat },
      supplier: { name: d.cp_name, vatNumber: d.cp_vat, eik: d.cp_eik, country: d.cp_country },
      supplierDoc: doc(d.supplier_doc_number, d.supplier_doc_date),
      original: doc(d.orig_number, d.orig_date),
      annulled: d.annulled_on ? { on: d.annulled_on, reason: d.reason ?? '' } : null,
      entries: d.entries,
      lines: lines.rows.map((l) => ({ ...l, ratePercent: l.rate })),
    };
  });
}

/** First protocols that can still be changed (чл. 117, ал. 4): posted and not annulled. */
export async function changeableProtocols(c: PoolClient): Promise<
  {
    id: string;
    number: string;
    issueDate: string;
    counterpartyId: string;
    basis: VatChargeBasis;
    supplierDocNumber: string | null;
    supplierDocDate: string | null;
  }[]
> {
  const r = await c.query<{
    id: string;
    number: string;
    issue_date: string;
    counterparty_id: string;
    charge_basis: VatChargeBasis;
    supplier_doc_number: string | null;
    supplier_doc_date: string | null;
  }>(
    `SELECT d.id, d.number, to_char(d.issue_date, 'YYYY-MM-DD') AS issue_date, d.counterparty_id,
            d.charge_basis, d.supplier_doc_number,
            to_char(d.supplier_doc_date, 'YYYY-MM-DD') AS supplier_doc_date
     FROM app.vat_document d
     WHERE d.kind = 'protocol' AND d.related_id IS NULL AND d.status = 'posted'
       AND NOT EXISTS (SELECT 1 FROM app.vat_protocol_annulment a WHERE a.document_id = d.id)
     ORDER BY d.number DESC LIMIT 2000`,
  );
  return r.rows.map((x) => ({
    id: x.id,
    number: x.number,
    issueDate: x.issue_date,
    counterpartyId: x.counterparty_id,
    basis: x.charge_basis,
    supplierDocNumber: x.supplier_doc_number,
    supplierDocDate: x.supplier_doc_date,
  }));
}

/** The next number and whether it can still be set (no protocol yet). */
export async function protocolNumbering(
  c: PoolClient,
): Promise<{ next: string; started: boolean }> {
  const r = await c.query<{ next: string | null; started: boolean }>(
    `SELECT (SELECT next_protocol_number::text FROM app.vat_setting) AS next,
            EXISTS (SELECT 1 FROM app.vat_document WHERE charge_basis IS NOT NULL) AS started`,
  );
  return { next: r.rows[0]?.next ?? '1', started: r.rows[0]?.started ?? false };
}

/** The first protocol number of a company that comes from another program. */
export async function saveProtocolNumber(
  pool: Pool,
  tenant: ReportTenant,
  next: string,
): Promise<{ ok: true } | { ok: false; problems: string[] }> {
  try {
    await withTenant(pool, tenant, (c) =>
      c.query(
        `INSERT INTO app.vat_setting (office_id, company_id, next_protocol_number) VALUES ($1, $2, $3)
         ON CONFLICT (company_id) DO UPDATE SET next_protocol_number = EXCLUDED.next_protocol_number`,
        [tenant.officeId, tenant.companyId, next],
      ),
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, problems: databaseProblems(err) };
  }
}
