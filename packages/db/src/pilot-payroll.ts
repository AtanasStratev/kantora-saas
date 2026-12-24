import {
  parsePilotCsv,
  parsePilotAmount,
  parsePilotDate,
  parsePilotResults,
  PilotDataError,
  type PilotResult,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { addAbsence } from './absences';
import { saveChildReliefDeclaration } from './child-relief';
import { createContract, createEmployee } from './employees';
import type { FieldKeys } from './field-crypto';
import { savePayrollSetting } from './payroll-preview';
import { approvePayrollRun, calculatePayrollRun, payrollRun } from './payroll-runs';
import type { ReportTenant } from './reports';

/**
 * Runs the pilot's months through the program (docs/phase7-plan.md step 12, ADR-0053): the
 * CSV files of docs/pilot/payroll-template/ filled in by the pilot, loaded into a fresh
 * company, calculated and approved month by month. The people are codes; the ЕГН is a
 * fictitious number made here, the birth date is 1 July of the year given (only the year
 * matters: born before 1960, КСО, чл. 6, ал. 3).
 */
export type PilotData = {
  company: { activityRow: string; kidDivision: string };
  employees: {
    code: string;
    birthYear: number;
    start: string;
    end: string | null;
    salary: string;
    hoursPerDay: string;
    seniorityPercent: string;
    positionCode: string;
  }[];
  absences: {
    code: string;
    kind: string;
    from: string;
    to: string;
    documentNo: string;
    continuesPrevious: boolean;
  }[];
  /** Optional: declarations for the advance child relief (ЗДБРБ 2026, ПЗР § 3, ал. 4). */
  childRelief: { code: string; declaredOn: string; children: number; disabledChildren: number }[];
  results: PilotResult[];
};

const KIND: Record<string, string> = {
  платен_отпуск: 'paid_leave',
  болничен: 'sick',
  неплатен_по_желание: 'unpaid_own',
  неплатен_работодател: 'unpaid_employer',
};

function read(dir: string, file: string, required = true): Record<string, string>[] {
  const p = join(dir, file);
  if (!existsSync(p)) {
    if (required) throw new PilotDataError(`Липсва файлът ${file}.`);
    return [];
  }
  return parsePilotCsv(readFileSync(p, 'utf8'));
}

export function loadPilotDir(dir: string): PilotData {
  const firma = read(dir, 'firma.csv')[0];
  if (!firma) throw new PilotDataError('firma.csv е празен.');
  const employees = read(dir, 'sluzhiteli.csv').map((r, i) => {
    const where = `sluzhiteli.csv, ред ${i + 2}`;
    const year = Number(r['родена_година']);
    if (!Number.isInteger(year) || year < 1900)
      throw new PilotDataError(`Годината на раждане (${where}).`);
    return {
      code: r['код'] ?? '',
      birthYear: year,
      start: parsePilotDate(r['договор_от'] ?? '', where),
      end: r['договор_до'] ? parsePilotDate(r['договор_до'], where) : null,
      salary: parsePilotAmount(r['заплата'] ?? '', where),
      hoursPerDay: (r['часа'] ?? '8') || '8',
      seniorityPercent: (r['клас_процент'] ?? '').replace(',', '.'),
      positionCode: r['нкпд'] ?? '',
    };
  });
  const absences = read(dir, 'otsastviya.csv', false).map((r, i) => {
    const where = `otsastviya.csv, ред ${i + 2}`;
    const kind = KIND[(r['вид'] ?? '').toLowerCase()];
    if (!kind) throw new PilotDataError(`Видът е ${Object.keys(KIND).join(' / ')} (${where}).`);
    return {
      code: r['код'] ?? '',
      kind,
      from: parsePilotDate(r['от'] ?? '', where),
      to: parsePilotDate(r['до'] ?? '', where),
      documentNo: r['болничен_номер'] ?? '',
      continuesPrevious: (r['продължение'] ?? '').toLowerCase() === 'да',
    };
  });
  const childRelief = read(dir, 'deca.csv', false).map((r, i) => {
    const where = `deca.csv, ред ${i + 2}`;
    const children = Number(r['деца'] ?? '0');
    const disabledChildren = Number(r['деца_с_увреждане'] || '0');
    if (!Number.isInteger(children) || !Number.isInteger(disabledChildren)) {
      throw new PilotDataError(`Броят деца е цяло число (${where}).`);
    }
    return {
      code: r['код'] ?? '',
      declaredOn: parsePilotDate(r['декларация_от'] ?? '', where),
      children: Math.min(children, 3),
      disabledChildren,
    };
  });
  return {
    childRelief,
    company: { activityRow: firma['ред_дейност'] ?? '', kidDivision: firma['кид'] ?? '' },
    employees,
    absences,
    results: parsePilotResults(read(dir, 'rezultati.csv')),
  };
}

/** Loads the data into the (empty) company of `tenant` and returns the program's results. */
export async function runPilot(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  data: PilotData,
): Promise<PilotResult[]> {
  const fail = (what: string, error: string) => {
    throw new PilotDataError(`${what}: ${error}`);
  };
  const s = await savePayrollSetting(pool, tenant, data.company);
  if (!s.ok) fail('firma.csv', s.error);
  const codeOf = new Map<string, string>();
  const contractOf = new Map<string, string>();
  for (const [i, e] of data.employees.entries()) {
    if (contractOf.has(e.code)) fail(e.code, 'кодът се повтаря (един договор на служител)');
    const created = await createEmployee(
      pool,
      tenant,
      keys,
      {
        fullName: `Служител ${e.code}`,
        idKind: 'egn',
        personId: `9998${String(i + 1).padStart(6, '0')}`,
        birthDate: `${e.birthYear}-07-01`,
        address: '',
        iban: '',
      },
      e.start,
    );
    if (!created.ok) return fail(e.code, created.error);
    const k = await createContract(pool, tenant, keys, created.id, {
      kind: 'labor',
      number: e.code,
      signedOn: e.start,
      startDate: e.start,
      endDate: e.end,
      term: {
        positionName: 'Длъжност',
        positionCode: e.positionCode,
        salary: e.salary,
        hoursPerDay: e.hoursPerDay,
        seniorityPercent: e.seniorityPercent,
      },
    });
    if (!k.ok) return fail(e.code, k.error);
    codeOf.set(created.id, e.code);
    contractOf.set(e.code, k.id);
  }
  const employeeOf = new Map([...codeOf].map(([id, code]) => [code, id]));
  for (const c of data.childRelief) {
    const id = employeeOf.get(c.code);
    if (!id) return fail(`deca.csv, ${c.code}`, 'няма такъв служител');
    const r = await saveChildReliefDeclaration(pool, tenant, id, {
      declaredOn: c.declaredOn,
      children: c.children,
      disabledChildren: c.disabledChildren,
    });
    if (!r.ok) fail(`deca.csv, ${c.code}`, r.error);
  }
  for (const a of data.absences) {
    const k = contractOf.get(a.code);
    if (!k) return fail(`otsastviya.csv, ${a.code}`, 'няма такъв служител');
    const r = await addAbsence(pool, tenant, k, {
      kind: a.kind,
      from: a.from,
      to: a.to,
      continuesPrevious: a.continuesPrevious,
      documentNo: a.documentNo,
    });
    if (!r.ok) fail(`otsastviya.csv, ${a.code} ${a.from}`, r.error);
  }
  const out: PilotResult[] = [];
  for (const month of [...new Set(data.results.map((x) => x.month))].sort()) {
    const [y, m] = month.split('-').map(Number);
    const run = await calculatePayrollRun(pool, tenant, keys, y ?? 0, m ?? 0, '');
    if (!run.ok) {
      return fail(
        month,
        'problems' in run && run.problems
          ? run.problems.map((p) => `${p.employee}: ${p.error}`).join('; ')
          : run.error,
      );
    }
    const ok = await approvePayrollRun(pool, tenant, keys, run.id);
    if (!ok.ok) fail(month, ok.error);
    const detail = await payrollRun(pool, tenant, keys, run.id);
    const sums = new Map<string, PilotResult>();
    for (const slip of detail?.slips ?? []) {
      if (slip.kind !== 'labor') continue;
      const code = codeOf.get(slip.employeeId) ?? slip.employeeId;
      const cur = sums.get(code);
      const add = (a: string | undefined, b: string) => new Decimal(a ?? 0).plus(b).toFixed(2);
      const taxBase = slip.lines.find((l) => l.code === 'tax_base')?.amount ?? '0';
      sums.set(code, {
        month,
        code,
        gross: add(cur?.gross, slip.gross),
        employeeContributions: add(cur?.employeeContributions, slip.employeeContributions),
        employerContributions: add(cur?.employerContributions, slip.employerContributions),
        taxBase: add(cur?.taxBase, taxBase),
        tax: add(cur?.tax, slip.tax),
        net: add(cur?.net, slip.net),
      });
    }
    out.push(...sums.values());
  }
  return out;
}
