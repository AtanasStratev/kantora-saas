import Decimal from 'decimal.js';
import { parseIban } from './iban';
import { cellDate, cellMoney, type ImportCell } from './import';

/**
 * A bank statement from CSV or Excel with a column mapping (docs/phase4-plan.md step 5,
 * ADR-0026). The banks' own formats (MT940, CAMT.053, their CSV) come later as ready
 * mappings or readers; this one reads any table once the user says which column is which.
 */
export type StatementMapping = {
  /** Rows above the data (headings): skipped. */
  headerRows: number;
  date: number;
  /** One signed column (+ = money in), or separate debit/credit columns. */
  amount: number | null;
  debit: number | null;
  credit: number | null;
  counterparty: number | null;
  counterpartyIban: number | null;
  description: number | null;
  reference: number | null;
};

export type StatementRow = {
  /** 1-based row of the file, for messages. */
  row: number;
  date: string;
  /** Signed: + money in (receipt to the account), − money out. */
  amount: string;
  counterparty: string;
  counterpartyIban: string | null;
  description: string;
  reference: string;
};
export type StatementIssue = { row: number; message: string };

export function mappingProblems(m: StatementMapping): string[] {
  const p: string[] = [];
  const single = m.amount !== null;
  const split = m.debit !== null || m.credit !== null;
  if (single === split)
    p.push('Изберете или колона „Сума“ (със знак), или колони „Дебит“ и „Кредит“.');
  if (split && (m.debit === null || m.credit === null))
    p.push('Изберете и двете колони: „Дебит“ и „Кредит“.');
  if (!Number.isInteger(m.headerRows) || m.headerRows < 0 || m.headerRows > 50) {
    p.push('Редовете със заглавия са от 0 до 50.');
  }
  return p;
}

const text = (c: ImportCell | undefined) => (c ? c.value.trim() : '');

/** Rows of the table → statement rows; empty rows are skipped, bad ones reported. */
export function parseStatement(
  rows: readonly (readonly (ImportCell | undefined)[])[],
  m: StatementMapping,
  opts: { date1904?: boolean } = {},
): { rows: StatementRow[]; issues: StatementIssue[] } {
  const out: StatementRow[] = [];
  const issues: StatementIssue[] = [];
  rows.forEach((r, i) => {
    if (i < m.headerRows) return;
    const row = i + 1;
    if (r.every((c) => text(c) === '')) return;
    const d = cellDate(r[m.date], opts.date1904 ?? false);
    if (!d.ok) return issues.push({ row, message: d.error });
    if (!d.value) return issues.push({ row, message: 'липсва дата' });
    let amount: Decimal;
    if (m.amount !== null) {
      const a = cellMoney(r[m.amount]);
      if (!a.ok) return issues.push({ row, message: a.error });
      if (!a.value) return issues.push({ row, message: 'липсва сума' });
      amount = new Decimal(a.value);
    } else {
      const deb = cellMoney(m.debit === null ? undefined : r[m.debit]);
      const cre = cellMoney(m.credit === null ? undefined : r[m.credit]);
      if (!deb.ok) return issues.push({ row, message: deb.error });
      if (!cre.ok) return issues.push({ row, message: cre.error });
      const out_ = new Decimal(deb.value ?? '0').abs();
      const in_ = new Decimal(cre.value ?? '0').abs();
      if (!out_.isZero() && !in_.isZero()) {
        return issues.push({ row, message: 'на един ред има и дебит, и кредит' });
      }
      amount = in_.minus(out_);
    }
    if (amount.isZero()) return issues.push({ row, message: 'сумата е нула' });
    let iban: string | null = null;
    if (m.counterpartyIban !== null && text(r[m.counterpartyIban])) {
      const p = parseIban(text(r[m.counterpartyIban]));
      if (p.ok) iban = p.value;
      else return issues.push({ row, message: `IBAN на контрагента: ${p.error}` });
    }
    out.push({
      row,
      date: d.value,
      amount: amount.toFixed(2),
      counterparty: m.counterparty === null ? '' : text(r[m.counterparty]).slice(0, 200),
      counterpartyIban: iban,
      description: m.description === null ? '' : text(r[m.description]).slice(0, 500),
      reference: m.reference === null ? '' : text(r[m.reference]).slice(0, 100),
    });
  });
  return { rows: out, issues };
}

/**
 * The text that identifies a transaction for the duplicate check: the bank's reference
 * when there is one, else date, amount, counterparty and description. It is hashed with
 * a key before storing (it may contain an IBAN).
 */
export function transactionKey(r: StatementRow): string {
  return r.reference
    ? `ref|${r.reference}`
    : ['row', r.date, r.amount, r.counterpartyIban ?? '', r.counterparty, r.description].join('|');
}

/**
 * CSV by RFC 4180 quoting: "a;""b""" → a;"b". The delimiter is the one of ; , TAB that
 * splits the first line into the most fields.
 */
export function parseCsv(textIn: string): string[][] {
  const t = textIn.replace(/^\uFEFF/, '');
  const first = t.split(/\r?\n/, 1)[0] ?? '';
  const delim = [';', ',', '\t'].reduce(
    (best, d) => (first.split(d).length > first.split(best).length ? d : best),
    ';',
  );
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) {
      if (ch === '"' && t[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** CSV cells as text cells for parseStatement. */
export const csvCells = (rows: readonly string[][]): ImportCell[][] =>
  rows.map((r) => r.map((value) => ({ type: 'text' as const, value })));
