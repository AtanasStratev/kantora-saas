import Decimal from 'decimal.js';
import type { StatementIssue, StatementRow } from './bank-statement';
import { parseIban } from './iban';
import { child, children, parseXml, textAt, type XmlNode } from './xml-tree';

/**
 * CAMT.053 (BankToCustomerStatement, ISO 20022): docs/phase4-plan.md step 7, ADR-0029.
 * Read by the official schemas in docs/legal/iso20022/ (versions 001.02 and 001.08). One
 * statement line per booked entry (Ntry with status BOOK): the entry's amount is what moved
 * the account, also for a batch of several payments. Entries not booked (PDNG, INFO) are
 * listed as skipped. The balances OPBD/PRCD (opening) and CLBD (closing) give the
 * reconciliation its closing balance, and opening + entries must equal closing.
 */
export const CAMT_VERSIONS = ['02', '08'] as const;
export type CamtVersion = (typeof CAMT_VERSIONS)[number];
const NS = 'urn:iso:std:iso:20022:tech:xsd:camt.053.001.';

export type CamtBalance = { date: string; amount: string };
export type CamtSkipped = { row: number; reason: string };
export type CamtStatement = {
  id: string;
  iban: string | null;
  currency: string | null;
  opening: CamtBalance | null;
  closing: CamtBalance | null;
  rows: StatementRow[];
  skipped: CamtSkipped[];
  /** Problems of this statement; the file is refused while there are any. */
  issues: StatementIssue[];
};
export type CamtParse =
  | {
      ok: true;
      version: CamtVersion;
      statements: CamtStatement[];
      /** The issues of all statements. */
      issues: StatementIssue[];
    }
  | { ok: false; error: string };

/** Amount by the schema: decimal ≥ 0, up to 5 decimals, 18 digits. */
const AMOUNT = /^\d{1,18}(\.\d{1,5})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}/;

function money(
  node: XmlNode | undefined,
  sign: string,
): { ok: true; v: Decimal; ccy: string } | { ok: false; error: string } {
  const t = node?.text.trim() ?? '';
  if (!AMOUNT.test(t)) return { ok: false, error: `неправилна сума „${t.slice(0, 30)}“` };
  const v = new Decimal(t);
  if (v.decimalPlaces() > 2)
    return { ok: false, error: `сумата ${t} има повече от 2 знака след точката` };
  if (sign !== 'CRDT' && sign !== 'DBIT')
    return { ok: false, error: 'липсва CdtDbtInd (CRDT/DBIT)' };
  return { ok: true, v: sign === 'DBIT' ? v.neg() : v, ccy: node?.attrs.Ccy ?? '' };
}

/** Dt or DtTm (the date as the bank wrote it). */
function dateOf(node: XmlNode | undefined): string | null {
  const t = textAt(node, 'Dt') || textAt(node, 'DtTm');
  return DATE.test(t) ? t.slice(0, 10) : null;
}

/** v02: Dbtr/Nm; v08: Dbtr/Pty/Nm. */
const partyName = (p: XmlNode | undefined) => textAt(p, 'Nm') || textAt(p, 'Pty', 'Nm');

function balance(stmt: XmlNode, codes: string[]): CamtBalance | { error: string } | null {
  for (const code of codes) {
    const b = children(stmt, 'Bal').find((x) => textAt(x, 'Tp', 'CdOrPrtry', 'Cd') === code);
    if (!b) continue;
    const m = money(child(b, 'Amt'), textAt(b, 'CdtDbtInd'));
    if (!m.ok) return { error: `салдо ${code}: ${m.error}` };
    const date = dateOf(child(b, 'Dt'));
    if (!date) return { error: `салдо ${code}: липсва дата` };
    return { date, amount: m.v.toFixed(2) };
  }
  return null;
}

export function parseCamt053(xml: string): CamtParse {
  const x = parseXml(xml);
  if (!x.ok) return { ok: false, error: `Файлът не е правилен XML: ${x.error}` };
  const doc = x.root;
  const version = doc.ns.startsWith(NS) ? doc.ns.slice(NS.length) : '';
  if (doc.name !== 'Document' || !version) {
    return { ok: false, error: 'Файлът не е извлечение CAMT.053 (BankToCustomerStatement).' };
  }
  if (!(CAMT_VERSIONS as readonly string[]).includes(version)) {
    return {
      ok: false,
      error: `CAMT.053 версия 001.${version} още не се чете (четат се 001.02 и 001.08). Изпратете примерен файл.`,
    };
  }
  const report = child(doc, 'BkToCstmrStmt');
  const stmts = children(report, 'Stmt');
  if (stmts.length === 0) return { ok: false, error: 'Файлът не съдържа извлечение (Stmt).' };

  const statements: CamtStatement[] = [];
  let row = 0;
  for (const s of stmts) {
    const acct = child(s, 'Acct');
    const ibanText = textAt(acct, 'Id', 'IBAN');
    const iban = ibanText ? parseIban(ibanText) : null;
    const st: CamtStatement = {
      id: textAt(s, 'Id'),
      iban: iban?.ok ? iban.value : null,
      currency: textAt(acct, 'Ccy') || null,
      opening: null,
      closing: null,
      rows: [],
      skipped: [],
      issues: [],
    };
    const issues = st.issues;
    const opening = balance(s, ['OPBD', 'PRCD']);
    const closing = balance(s, ['CLBD']);
    for (const b of [opening, closing]) {
      if (b && 'error' in b) issues.push({ row: 0, message: `Извлечение ${st.id}: ${b.error}` });
    }
    st.opening = opening && !('error' in opening) ? opening : null;
    st.closing = closing && !('error' in closing) ? closing : null;

    let sum = new Decimal(0);
    let bad = false;
    for (const n of children(s, 'Ntry')) {
      row++;
      const status = textAt(n, 'Sts', 'Cd') || textAt(n, 'Sts');
      if (status !== 'BOOK') {
        st.skipped.push({ row, reason: `не е осчетоводен от банката (статус ${status || '—'})` });
        continue;
      }
      const sign = textAt(n, 'CdtDbtInd');
      const m = money(child(n, 'Amt'), sign);
      if (!m.ok) {
        issues.push({ row, message: m.error });
        bad = true;
        continue;
      }
      const ccy = st.currency ?? m.ccy;
      if (m.ccy !== ccy) {
        issues.push({
          row,
          message: `валутата ${m.ccy} се различава от валутата на сметката ${ccy}`,
        });
        bad = true;
        continue;
      }
      st.currency = ccy;
      const date = dateOf(child(n, 'BookgDt'));
      if (!date) {
        issues.push({ row, message: 'липсва дата на осчетоводяване (BookgDt)' });
        bad = true;
        continue;
      }
      if (m.v.isZero()) {
        st.skipped.push({ row, reason: 'сумата е нула' });
        continue;
      }
      sum = sum.plus(m.v);
      const txs = children(n, 'NtryDtls').flatMap((d) => children(d, 'TxDtls'));
      const one = txs.length === 1 ? txs[0] : undefined;
      // Money in: the payer is the counterparty; money out: the payee.
      const side = sign === 'CRDT' ? 'Dbtr' : 'Cdtr';
      const ibanRaw = textAt(one, 'RltdPties', `${side}Acct`, 'Id', 'IBAN');
      const cpIban = ibanRaw ? parseIban(ibanRaw) : null;
      const remit = txs.flatMap((t) => [
        ...children(child(t, 'RmtInf'), 'Ustrd').map((u) => u.text.trim()),
        ...children(child(t, 'RmtInf'), 'Strd').map((u) => textAt(u, 'CdtrRefInf', 'Ref')),
      ]);
      const description =
        remit.filter(Boolean).join(' ') ||
        txs
          .map((t) => textAt(t, 'AddtlTxInf'))
          .filter(Boolean)
          .join(' ') ||
        textAt(n, 'AddtlNtryInf');
      st.rows.push({
        row,
        date,
        amount: m.v.toFixed(2),
        counterparty: partyName(child(one, 'RltdPties', side)).slice(0, 200),
        counterpartyIban: cpIban?.ok ? cpIban.value : null,
        description: description.replace(/\s+/g, ' ').slice(0, 500),
        // The bank's own reference is unique; NtryRef may be a running number per file.
        reference: (textAt(n, 'AcctSvcrRef') || textAt(one, 'Refs', 'AcctSvcrRef')).slice(0, 100),
      });
    }
    if (!bad && st.opening && st.closing) {
      const expected = new Decimal(st.opening.amount).plus(sum);
      if (!expected.equals(st.closing.amount)) {
        issues.push({
          row: 0,
          message: `Извлечение ${st.id}: началното салдо ${st.opening.amount} и движенията ${sum.toFixed(2)} не дават крайното салдо ${st.closing.amount}.`,
        });
      }
    }
    statements.push(st);
  }
  return {
    ok: true,
    version: version as CamtVersion,
    statements,
    issues: statements.flatMap((s) => s.issues),
  };
}

export type CamtPick =
  | {
      ok: true;
      rows: StatementRow[];
      skipped: CamtSkipped[];
      issues: StatementIssue[];
      opening: CamtBalance | null;
      closing: CamtBalance | null;
    }
  | { ok: false; error: string };

const tail = (iban: string | null) => (iban ? `…${iban.slice(-4)}` : 'без IBAN');

/**
 * The statements of the file for one bank account (same IBAN and currency). Several days
 * in one file are joined: each next opening balance must equal the previous closing one.
 */
export function pickCamtStatements(
  parsed: Extract<CamtParse, { ok: true }>,
  account: { iban: string; currency: string },
): CamtPick {
  const mine = parsed.statements.filter((s) => s.iban === account.iban);
  if (mine.length === 0) {
    const found = [...new Set(parsed.statements.map((s) => tail(s.iban)))].join(', ');
    return {
      ok: false,
      error: `Извлечението е за сметка ${found}, а избраната сметка е ${tail(account.iban)}.`,
    };
  }
  const ccy = mine.find((s) => s.currency && s.currency !== account.currency)?.currency;
  if (ccy) {
    return { ok: false, error: `Извлечението е в ${ccy}, а сметката е в ${account.currency}.` };
  }
  const sorted = [...mine].sort((a, b) =>
    (a.closing?.date ?? a.rows[0]?.date ?? '').localeCompare(
      b.closing?.date ?? b.rows[0]?.date ?? '',
    ),
  );
  for (let k = 1; k < sorted.length; k++) {
    const prev = sorted[k - 1]?.closing;
    const next = sorted[k]?.opening;
    if (prev && next && !new Decimal(prev.amount).equals(next.amount)) {
      return {
        ok: false,
        error: `Между извлечения ${sorted[k - 1]?.id ?? ''} и ${sorted[k]?.id ?? ''} салдото не съвпада: липсва ли извлечение?`,
      };
    }
  }
  return {
    ok: true,
    rows: sorted.flatMap((s) => s.rows),
    skipped: sorted.flatMap((s) => s.skipped),
    issues: sorted.flatMap((s) => s.issues),
    opening: sorted[0]?.opening ?? null,
    closing: sorted[sorted.length - 1]?.closing ?? null,
  };
}
