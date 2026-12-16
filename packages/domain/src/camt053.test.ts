import { describe, expect, it } from 'vitest';
import { parseCamt053, pickCamtStatements } from './camt053';

// Fictitious IBANs with valid check digits (ISO 13616); the account codes are test data.
const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};
const OWN = iban('TEST00000000000001');
const PAYER = iban('TEST00000000000099');

type Entry = {
  amt: string;
  sign: 'CRDT' | 'DBIT';
  sts?: string;
  date?: string;
  ref?: string;
  party?: string;
  partyIban?: string;
  ustrd?: string[];
  ccy?: string;
  txs?: number;
};

/** A statement in the element order of the schema; v08 wraps the status and party name. */
function camt(
  v: '02' | '08',
  entries: Entry[],
  opts: {
    opening?: string;
    closing?: string;
    account?: string;
    id?: string;
    openCode?: string;
  } = {},
) {
  const bal = (code: string, amt: string) => {
    const neg = amt.startsWith('-');
    return `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${neg ? amt.slice(1) : amt}</Amt><CdtDbtInd>${neg ? 'DBIT' : 'CRDT'}</CdtDbtInd><Dt><Dt>2026-12-0${code === 'CLBD' ? 3 : 1}</Dt></Dt></Bal>`;
  };
  const party = (e: Entry) => {
    if (!e.party) return '';
    const side = e.sign === 'CRDT' ? 'Dbtr' : 'Cdtr';
    const nm = v === '02' ? `<Nm>${e.party}</Nm>` : `<Pty><Nm>${e.party}</Nm></Pty>`;
    const acct = e.partyIban
      ? `<${side}Acct><Id><IBAN>${e.partyIban}</IBAN></Id></${side}Acct>`
      : '';
    return `<RltdPties><${side}>${nm}</${side}>${acct}</RltdPties>`;
  };
  const tx = (e: Entry) =>
    `<TxDtls><Refs><EndToEndId>E2E</EndToEndId></Refs>${party(e)}${
      e.ustrd ? `<RmtInf>${e.ustrd.map((u) => `<Ustrd>${u}</Ustrd>`).join('')}</RmtInf>` : ''
    }</TxDtls>`;
  const ntry = (e: Entry) => {
    const sts = e.sts ?? 'BOOK';
    return `<Ntry><NtryRef>1</NtryRef><Amt Ccy="${e.ccy ?? 'EUR'}">${e.amt}</Amt><CdtDbtInd>${e.sign}</CdtDbtInd>${
      v === '02' ? `<Sts>${sts}</Sts>` : `<Sts><Cd>${sts}</Cd></Sts>`
    }${e.date === '' ? '' : `<BookgDt><Dt>${e.date ?? '2026-12-02'}</Dt></BookgDt>`}<ValDt><Dt>2026-12-02</Dt></ValDt>${
      e.ref ? `<AcctSvcrRef>${e.ref}</AcctSvcrRef>` : ''
    }<BkTxCd/><NtryDtls>${Array.from({ length: e.txs ?? 1 }, () => tx(e)).join('')}</NtryDtls></Ntry>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.${v}">
 <BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-12-03T18:00:00</CreDtTm></GrpHdr>
  <Stmt><Id>${opts.id ?? 'S1'}</Id><CreDtTm>2026-12-03T18:00:00</CreDtTm>
   <Acct><Id><IBAN>${opts.account ?? OWN}</IBAN></Id><Ccy>EUR</Ccy></Acct>
   ${bal(opts.openCode ?? 'OPBD', opts.opening ?? '100.00')}${opts.closing === undefined ? '' : bal('CLBD', opts.closing)}
   ${entries.map(ntry).join('\n')}
  </Stmt>
 </BkToCstmrStmt>
</Document>`;
}

const sample: Entry[] = [
  {
    amt: '1000.00',
    sign: 'CRDT',
    ref: 'BANKREF-1',
    party: 'Клиент ООД',
    partyIban: PAYER,
    ustrd: ['Плащане по фактура', '0000000123'],
  },
  { amt: '300', sign: 'DBIT', ref: 'BANKREF-2', party: 'Наем ЕООД', ustrd: ['Наем 12'] },
  { amt: '5.00', sign: 'DBIT', sts: 'PDNG' },
];

describe('parseCamt053', () => {
  for (const v of ['02', '08'] as const) {
    it(`reads booked entries, sign, counterparty and balances (001.${v})`, () => {
      const r = parseCamt053(camt(v, sample, { closing: '800.00' }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.version).toBe(v);
      expect(r.issues).toEqual([]);
      const s = r.statements[0];
      expect(s?.iban).toBe(OWN);
      expect(s?.opening).toEqual({ date: '2026-12-01', amount: '100.00' });
      expect(s?.closing).toEqual({ date: '2026-12-03', amount: '800.00' });
      expect(s?.rows).toEqual([
        {
          row: 1,
          date: '2026-12-02',
          amount: '1000.00',
          counterparty: 'Клиент ООД',
          counterpartyIban: PAYER,
          description: 'Плащане по фактура 0000000123',
          reference: 'BANKREF-1',
        },
        {
          row: 2,
          date: '2026-12-02',
          amount: '-300.00',
          counterparty: 'Наем ЕООД',
          counterpartyIban: null,
          description: 'Наем 12',
          reference: 'BANKREF-2',
        },
      ]);
      expect(s?.skipped).toEqual([{ row: 3, reason: 'не е осчетоводен от банката (статус PDNG)' }]);
    });
  }

  it('checks opening + entries = closing', () => {
    const r = parseCamt053(camt('02', sample, { closing: '800.01' }));
    expect(r.ok && r.issues[0]?.message).toMatch(/не дават крайното салдо 800.01/);
  });

  it('a debit balance is negative; PRCD stands for the opening one', () => {
    const r = parseCamt053(
      camt('08', [{ amt: '50', sign: 'CRDT' }], {
        opening: '-20.00',
        closing: '30.00',
        openCode: 'PRCD',
      }),
    );
    expect(r.ok && r.issues).toEqual([]);
    expect(r.ok && r.statements[0]?.opening?.amount).toBe('-20.00');
  });

  it('a batch keeps the entry amount, with no single counterparty', () => {
    const r = parseCamt053(
      camt('02', [{ amt: '40.00', sign: 'DBIT', party: 'Служител', ustrd: ['Заплата'], txs: 2 }], {
        closing: '60.00',
      }),
    );
    const row = r.ok ? r.statements[0]?.rows[0] : undefined;
    expect(row?.amount).toBe('-40.00');
    expect(row?.counterparty).toBe('');
    expect(row?.description).toBe('Заплата Заплата');
  });

  it('reports bad amounts, other currency and missing booking date by entry', () => {
    const r = parseCamt053(
      camt('02', [
        { amt: '1.234', sign: 'CRDT' },
        { amt: '5', sign: 'CRDT', ccy: 'USD' },
        { amt: '5', sign: 'CRDT', date: '' },
        { amt: '-5', sign: 'CRDT' },
      ]),
    );
    expect(r.ok && r.issues.map((i) => i.row)).toEqual([1, 2, 3, 4]);
  });

  it('refuses what is not CAMT.053 or a version without its schema here', () => {
    expect(parseCamt053('<a/>').ok).toBe(false);
    expect(parseCamt053(camt('02', []).replace('001.02', '001.04'))).toEqual({
      ok: false,
      error: expect.stringContaining('001.04'),
    });
    expect(parseCamt053('<!DOCTYPE x><x/>')).toEqual({
      ok: false,
      error: expect.stringContaining('DOCTYPE'),
    });
  });
});

describe('pickCamtStatements', () => {
  const ok = (xml: string) => {
    const r = parseCamt053(xml);
    if (!r.ok) throw new Error(r.error);
    return r;
  };

  it('takes the statement of the chosen account', () => {
    const p = pickCamtStatements(ok(camt('02', sample, { closing: '800.00' })), {
      iban: OWN,
      currency: 'EUR',
    });
    expect(p.ok && p.rows.length).toBe(2);
    expect(p.ok && p.closing?.amount).toBe('800.00');
  });

  it('refuses another account or currency', () => {
    const parsed = ok(camt('02', sample, { closing: '800.00' }));
    expect(pickCamtStatements(parsed, { iban: PAYER, currency: 'EUR' })).toEqual({
      ok: false,
      error: expect.stringContaining(`…${OWN.slice(-4)}`),
    });
    expect(pickCamtStatements(parsed, { iban: OWN, currency: 'BGN' }).ok).toBe(false);
  });

  it('joins several days and checks they follow each other', () => {
    const day = (id: string, open: string, close: string, ref: string, date: string) =>
      camt('02', [{ amt: '10', sign: 'CRDT', ref, date }], { id, opening: open, closing: close })
        .replace(/[\s\S]*<Stmt>/, '<Stmt>')
        .replace(/<\/Stmt>[\s\S]*/, '</Stmt>')
        .replaceAll('2026-12-03', date);
    const two = (secondOpen: string) =>
      camt('02', []).replace(
        /<Stmt>[\s\S]*<\/Stmt>/,
        day('D2', secondOpen, (Number(secondOpen) + 10).toFixed(2), 'R2', '2026-12-04') +
          day('D1', '100.00', '110.00', 'R1', '2026-12-02'),
      );
    const joined = pickCamtStatements(ok(two('110.00')), { iban: OWN, currency: 'EUR' });
    expect(joined.ok && joined.rows.map((r) => r.reference)).toEqual(['R1', 'R2']);
    expect(joined.ok && joined.opening?.amount).toBe('100.00');
    expect(joined.ok && joined.closing?.amount).toBe('120.00');
    expect(pickCamtStatements(ok(two('115.00')), { iban: OWN, currency: 'EUR' })).toEqual({
      ok: false,
      error: expect.stringContaining('липсва ли извлечение'),
    });
  });
});
