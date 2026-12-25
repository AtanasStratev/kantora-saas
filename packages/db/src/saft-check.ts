import { createHash } from 'node:crypto';
import {
  parseXml,
  saftBusinessRules,
  saftLinedXml,
  saftLinePaths,
  saftNodesAt,
  saftRefOf,
  saftSchemaMessage,
  type SaftCheckCodes,
  type SaftCheckRef,
  type SaftFileKind,
  type SaftIssue,
} from '@kantora/domain';
import type { PoolClient } from 'pg';
import { validateXML } from 'xmllint-wasm';
import type { FieldKeys } from './field-crypto';
import { writeSaftAnnual } from './saft-annual';
import { writeSaftMonthly } from './saft-monthly';
import { writeSaftOnDemand } from './saft-ondemand';

/**
 * The check of a SAF-T file inside the program (phase 8 step 8, ADR-0060): the file is
 * generated in memory from the same read-only snapshot as the download, checked against the
 * NRA XSD of its version (stored in app.saft_schema, run by xmllint-wasm) and against the
 * business rules of the package (packages/domain/saft-check.ts). Every finding is in
 * Bulgarian with a link to the document, account or counterparty behind it.
 */

/** Findings shown at most; the rest are counted in one closing line. */
export const SAFT_CHECK_LIMIT = 200;

export type SaftSchemaFinding = { line: number | null; message: string };

/**
 * The XSD check alone. The file is first put one opening tag per line (saftLinedXml), so a
 * finding's line names one element. Messages are libxml2's, untranslated; null when the
 * schema itself could not be compiled.
 */
export async function saftSchemaCheck(
  lined: string,
  xsd: string,
): Promise<{ valid: boolean; findings: SaftSchemaFinding[] } | null> {
  const r = await validateXML({
    xml: [{ fileName: 'file.xml', contents: lined }],
    schema: [{ fileName: 'schema.xsd', contents: xsd }],
    // libxml2 holds the whole document: up to 2 GB of WebAssembly memory for large files.
    initialMemoryPages: 256,
    maxMemoryPages: 32768,
  });
  // The NRA schema declares a documentation namespace that libxml2 warns about
  // ("xmlns:doc ... is not a valid URI"); only findings about the file count.
  const findings = r.errors
    .filter((e) => e.rawMessage.startsWith('file.xml:'))
    .map((e) => ({ line: e.loc?.lineNumber ?? null, message: e.message }));
  if (!r.valid && findings.length === 0) return null;
  return { valid: r.valid, findings };
}

/** The NRA nomenclatures of a version, in the shape the business rules take. */
export async function saftCheckCodes(c: PoolClient, version: string): Promise<SaftCheckCodes> {
  const rows = (
    await c.query<{ kind: string; code: string; attrs: Record<string, string> | null }>(
      'SELECT kind, code, attrs FROM app.saft_nomenclature WHERE version = $1',
      [version],
    )
  ).rows;
  const set = (kind: string) => new Set(rows.filter((r) => r.kind === kind).map((r) => r.code));
  return {
    account: set('account'),
    tax: new Map(rows.filter((r) => r.kind === 'tax').map((r) => [r.code, r.attrs?.taxType ?? ''])),
    invoiceType: set('invoice_type'),
    paymentMethod: set('payment_method'),
    paymentMechanism: set('payment_mechanism'),
    stockMovement: set('stock_movement'),
    assetMovement: set('asset_movement'),
    vatTaxType: set('vat_tax_type'),
    inventoryType: set('inventory_type'),
    uom: set('uom'),
    country: set('country'),
    region: set('region'),
    currency: set('currency'),
    cn8: set('cn8'),
    ibanLength: new Map(
      rows
        .filter((r) => r.kind === 'iban_format' && r.attrs?.length)
        .map((r) => [r.code, Number(r.attrs?.length)]),
    ),
  };
}

const UUID_HEX = /^15([0-9A-F]{32})$/;

/** Links for references, looked up once per value; null when nothing matches for sure. */
function linker(c: PoolClient, from: string, to: string) {
  const cache = new Map<string, Promise<string | null>>();
  const one = async (sql: string, args: unknown[]) => {
    const r = await c.query<{ id: string }>(sql, args);
    return r.rows.length === 1 ? (r.rows[0]?.id ?? null) : null;
  };
  const resolve = async (ref: SaftCheckRef): Promise<string | null> => {
    switch (ref.kind) {
      case 'account':
        return '/accounts/saft';
      case 'company':
        return '/saft#company';
      case 'product':
        return '/stock/items';
      case 'entry': {
        if (!/^\d+$/.test(ref.number) || ref.number === '0') return null;
        const id = await one(
          `SELECT id FROM app.journal_entry
           WHERE number = $1 AND status = 'posted' AND entry_date BETWEEN $2::date AND $3::date`,
          [Number(ref.number), from, to],
        );
        return id ? `/journal/${id}` : null;
      }
      case 'asset': {
        const id = await one('SELECT id FROM app.fixed_asset WHERE inventory_no = $1', [ref.id]);
        return id ? `/assets/${id}` : null;
      }
      case 'movement': {
        const m = /^(\d{4})\/(\d+)$/.exec(ref.reference);
        if (!m) return null;
        const id = await one('SELECT id FROM app.stock_movement WHERE year = $1 AND number = $2', [
          Number(m[1]),
          Number(m[2]),
        ]);
        return id ? `/stock/movements/${id}` : null;
      }
      case 'party': {
        const hex = UUID_HEX.exec(ref.id)?.[1];
        let id: string | null = null;
        if (hex) {
          const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
          id = await one('SELECT id FROM app.counterparty WHERE id = $1::uuid', [
            uuid.toLowerCase(),
          ]);
        } else if (ref.id.startsWith('10')) {
          id = await one('SELECT id FROM app.counterparty WHERE eik = $1', [ref.id.slice(2)]);
        } else if (ref.id.startsWith('11') || ref.id.startsWith('12')) {
          id = await one('SELECT id FROM app.counterparty WHERE vat_number = $1', [
            ref.id.slice(2),
          ]);
        }
        return id ? `/counterparties/${id}` : null;
      }
    }
  };
  return (ref: SaftCheckRef | undefined) => {
    if (!ref) return Promise.resolve(null);
    const key = JSON.stringify(ref);
    let p = cache.get(key);
    if (!p) {
      p = resolve(ref);
      cache.set(key, p);
    }
    return p;
  };
}

/** "Запис № 7", "Актив ДМА-3" … for schema findings, whose message names only the element. */
function refLabel(ref: SaftCheckRef | undefined): string {
  switch (ref?.kind) {
    case 'entry':
      return ref.number && ref.number !== '0' ? `Запис № ${ref.number}: ` : '';
    case 'asset':
      return `Актив ${ref.id}: `;
    case 'movement':
      return `Движение ${ref.reference}: `;
    case 'party':
      return `Контрагент ${ref.id}: `;
    case 'account':
      return `Сметка ${ref.code}: `;
    case 'product':
      return `Артикул ${ref.code}: `;
    case 'company':
      return 'Данни на фирмата: ';
    default:
      return '';
  }
}

export type SaftCheckTarget =
  | { kind: 'monthly'; year: number; month: number }
  | { kind: 'annual'; year: number }
  | { kind: 'ondemand'; from: string; to: string };

export type SaftCheckResult =
  | { ok: false; issues: SaftIssue[] }
  | {
      ok: true;
      version: string;
      fileName: string;
      bytes: number;
      sha256: string;
      /** Findings of the XSD and of the business rules; empty means the file passed. */
      issues: SaftIssue[];
      schemaFindings: number;
      ruleFindings: number;
    };

/**
 * Generates the file of the target into memory and checks it. Readiness errors come back
 * as they are (the file is not generated); otherwise the findings of both checks.
 * Call inside withTenant with { snapshot: true }, the same as the download.
 */
export async function checkSaftFile(
  c: PoolClient,
  o: SaftCheckTarget & {
    keys: FieldKeys;
    companyId: string;
    software: { company: string; id: string; version: string };
  },
): Promise<SaftCheckResult> {
  const chunks: string[] = [];
  const common = {
    keys: o.keys,
    companyId: o.companyId,
    software: o.software,
    write: (s: string) => {
      chunks.push(s);
      return Promise.resolve();
    },
  };
  const gen =
    o.kind === 'annual'
      ? await writeSaftAnnual(c, { ...common, year: o.year })
      : o.kind === 'ondemand'
        ? await writeSaftOnDemand(c, { ...common, from: o.from, to: o.to })
        : await writeSaftMonthly(c, { ...common, year: o.year, month: o.month });
  if (!gen.ok) return { ok: false, issues: gen.issues };
  const { version, fileName } = gen.summary;
  const xml = chunks.join('');
  const bytes = Buffer.byteLength(xml, 'utf8');
  const sha256 = createHash('sha256').update(xml, 'utf8').digest('hex');
  const kind: SaftFileKind = o.kind === 'annual' ? 'A' : o.kind === 'ondemand' ? 'D' : 'M';
  const found = await checkSaftXml(c, { xml, version, kind });
  return { ok: true, version, fileName, bytes, sha256, ...found };
}

export type SaftXmlFindings = {
  issues: SaftIssue[];
  schemaFindings: number;
  ruleFindings: number;
};

/** Both checks on a file that already exists (generated here, or a copy under test). */
export async function checkSaftXml(
  c: PoolClient,
  o: { xml: string; version: string; kind: SaftFileKind },
): Promise<SaftXmlFindings> {
  const { xml, version } = o;
  const issues: SaftIssue[] = [];
  const parsed = parseXml(xml);
  if (!parsed.ok) {
    issues.push({
      severity: 'error',
      code: 'XML',
      message: `Файлът не е четим XML: ${parsed.error}`,
    });
    return { issues, schemaFindings: 1, ruleFindings: 0 };
  }
  const root = parsed.root;
  const header = root.children.find((n) => n.name === 'Header');
  const criteria = header?.children.find((n) => n.name === 'SelectionCriteria');
  const date = (name: string) => criteria?.children.find((n) => n.name === name)?.text.trim() ?? '';
  const link = linker(c, date('SelectionStartDate'), date('SelectionEndDate'));

  // --- XSD ---------------------------------------------------------------------------------
  const xsd = (
    await c.query<{ xsd: string }>('SELECT xsd FROM app.saft_schema WHERE version = $1', [version])
  ).rows[0]?.xsd;
  let schemaFindings: number;
  if (!xsd) {
    schemaFindings = 1;
    issues.push({
      severity: 'error',
      code: 'XSD',
      message: `Схемата (XSD) на версия ${version} не е заредена: файлът не може да се провери.`,
    });
  } else {
    const lined = saftLinedXml(xml);
    const res = await saftSchemaCheck(lined, xsd);
    if (!res) {
      schemaFindings = 1;
      issues.push({
        severity: 'error',
        code: 'XSD',
        message: `Схемата (XSD) на версия ${version} не може да се зареди.`,
      });
    } else {
      schemaFindings = res.findings.length;
      const paths = saftLinePaths(lined);
      for (const f of res.findings.slice(0, SAFT_CHECK_LIMIT)) {
        const path = f.line ? (paths[f.line - 1] ?? '') : '';
        const ref = path ? saftRefOf(saftNodesAt(root, path)) : undefined;
        const href = await link(ref);
        issues.push({
          severity: 'error',
          code: 'XSD',
          message: `${refLabel(ref)}${saftSchemaMessage(f.message)}`,
          ...(href ? { href } : {}),
        });
      }
    }
  }

  // --- Business rules ------------------------------------------------------------------------
  const rules = saftBusinessRules(root, o.kind, await saftCheckCodes(c, version));
  for (const r of rules.slice(0, SAFT_CHECK_LIMIT)) {
    const href = await link(r.ref);
    issues.push({ severity: 'error', code: r.rule, message: r.message, ...(href ? { href } : {}) });
  }
  const hidden =
    Math.max(0, schemaFindings - SAFT_CHECK_LIMIT) + Math.max(0, rules.length - SAFT_CHECK_LIMIT);
  if (hidden > 0) {
    issues.push({
      severity: 'error',
      code: 'MORE',
      message: `Още ${hidden} несъответствия не са показани. Поправете горните и проверете отново.`,
    });
  }
  return { issues, schemaFindings, ruleFindings: rules.length };
}
