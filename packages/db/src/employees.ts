import {
  checkContractDates,
  isIsoDate,
  parseBirthDate,
  parseHoursPerDay,
  parseIban,
  parseSeniorityPercent,
  parsePersonId,
  parsePositionCode,
  parseWage,
  type PersonIdKind,
} from '@kantora/domain';
import { DatabaseError, type Pool, type PoolClient } from 'pg';
import { blindIndex, decryptField, encryptField, type FieldKeys } from './field-crypto';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Employees and contracts (docs/phase7-plan.md step 2, ADR-0044). Personal data and every
 * sum are encrypted here, before the database; the context binds a value to its field and
 * company. Only the owner and the payroll role see these rows (RLS). Database messages
 * never carry the plain values: only ciphertext and the blind index go in.
 */
const ctx = {
  egn: (c: string) => `employee.egn:${c}`,
  address: (c: string) => `employee.address:${c}`,
  iban: (c: string) => `employee.iban:${c}`,
  amount: (c: string) => `employment_contract.amount:${c}`,
  salary: (c: string) => `contract_term.salary:${c}`,
};

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

function dbError(e: unknown): { ok: false; error: string } {
  if (e instanceof DatabaseError) {
    if (e.code === '23505') return { ok: false, error: 'Служител с това ЕГН/ЛНЧ вече е въведен.' };
    if (e.code === '42501')
      return { ok: false, error: 'Нямате право да променяте данните за ТРЗ.' };
    // Our own trigger messages (Bulgarian, no personal data).
    if (e.code === '23514' && /[А-я]/.test(e.message)) return { ok: false, error: e.message };
  }
  throw e;
}

export type EmployeeListItem = {
  id: string;
  fullName: string;
  idKind: PersonIdKind;
  personIdLast4: string;
  isActive: boolean;
  activeContracts: number;
};

export async function employees(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
): Promise<EmployeeListItem[]> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{
      id: string;
      full_name: string;
      id_kind: PersonIdKind;
      egn_enc: string;
      is_active: boolean;
      active_contracts: number;
    }>(
      `SELECT e.id, e.full_name, e.id_kind, e.egn_enc, e.is_active,
              (SELECT count(*)::int FROM app.employment_contract k
               WHERE k.employee_id = e.id AND k.terminated_on IS NULL
                 AND (k.end_date IS NULL OR k.end_date >= current_date)) AS active_contracts
       FROM app.employee e ORDER BY e.is_active DESC, e.full_name`,
    );
    return r.rows.map((e) => ({
      id: e.id,
      fullName: e.full_name,
      idKind: e.id_kind,
      personIdLast4: decryptField(keys, e.egn_enc, ctx.egn(tenant.companyId)).slice(-4),
      isActive: e.is_active,
      activeContracts: e.active_contracts,
    }));
  });
}

export type ContractTerm = {
  id: string;
  validFrom: string;
  positionName: string;
  positionCode: string;
  salary: string;
  hoursPerDay: number;
  seniorityPercent: string;
  agreementNo: string;
};

export type Contract = {
  id: string;
  kind: 'labor' | 'civil';
  number: string;
  signedOn: string;
  startDate: string;
  endDate: string | null;
  terminatedOn: string | null;
  terminationBasis: string;
  subject: string;
  amount: string | null;
  /** Yearly days of paid leave agreed in the contract; null = the legal minimum. */
  annualLeaveDays: number | null;
  terms: ContractTerm[];
};

export type EmployeeDetail = {
  id: string;
  fullName: string;
  idKind: PersonIdKind;
  personId: string;
  birthDate: string;
  address: string;
  iban: string | null;
  isActive: boolean;
  contracts: Contract[];
};

export async function employee(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  id: string,
): Promise<EmployeeDetail | null> {
  const co = tenant.companyId;
  return withTenant(pool, tenant, async (c) => {
    const e = (
      await c.query<{
        id: string;
        full_name: string;
        id_kind: PersonIdKind;
        egn_enc: string;
        birth_date: string;
        address_enc: string | null;
        iban_enc: string | null;
        is_active: boolean;
      }>(
        `SELECT id, full_name, id_kind, egn_enc, birth_date::text, address_enc, iban_enc, is_active
         FROM app.employee WHERE id = $1`,
        [id],
      )
    ).rows[0];
    if (!e) return null;
    const contracts = await c.query<{
      id: string;
      kind: 'labor' | 'civil';
      number: string;
      signed_on: string;
      start_date: string;
      end_date: string | null;
      terminated_on: string | null;
      termination_basis: string;
      subject: string;
      amount_enc: string | null;
      annual_leave_days: number | null;
    }>(
      `SELECT id, kind, number, signed_on::text, start_date::text, end_date::text,
              terminated_on::text, termination_basis, subject, amount_enc, annual_leave_days
       FROM app.employment_contract WHERE employee_id = $1 ORDER BY start_date DESC, created_at DESC`,
      [id],
    );
    const terms = await c.query<{
      id: string;
      contract_id: string;
      valid_from: string;
      position_name: string;
      position_code: string;
      salary_enc: string;
      hours_per_day: number;
      seniority_percent: string;
      agreement_no: string;
    }>(
      `SELECT t.id, t.contract_id, t.valid_from::text, t.position_name, t.position_code,
              t.salary_enc, t.hours_per_day, t.seniority_percent::text, t.agreement_no
       FROM app.contract_term t JOIN app.employment_contract k ON k.id = t.contract_id
       WHERE k.employee_id = $1 ORDER BY t.valid_from`,
      [id],
    );
    return {
      id: e.id,
      fullName: e.full_name,
      idKind: e.id_kind,
      personId: decryptField(keys, e.egn_enc, ctx.egn(co)),
      birthDate: e.birth_date,
      address: e.address_enc ? decryptField(keys, e.address_enc, ctx.address(co)) : '',
      iban: e.iban_enc ? decryptField(keys, e.iban_enc, ctx.iban(co)) : null,
      isActive: e.is_active,
      contracts: contracts.rows.map((k) => ({
        id: k.id,
        kind: k.kind,
        number: k.number,
        signedOn: k.signed_on,
        startDate: k.start_date,
        endDate: k.end_date,
        terminatedOn: k.terminated_on,
        terminationBasis: k.termination_basis,
        subject: k.subject,
        amount: k.amount_enc ? decryptField(keys, k.amount_enc, ctx.amount(co)) : null,
        annualLeaveDays: k.annual_leave_days,
        terms: terms.rows
          .filter((t) => t.contract_id === k.id)
          .map((t) => ({
            id: t.id,
            validFrom: t.valid_from,
            positionName: t.position_name,
            positionCode: t.position_code,
            salary: decryptField(keys, t.salary_enc, ctx.salary(co)),
            hoursPerDay: t.hours_per_day,
            seniorityPercent: t.seniority_percent,
            agreementNo: t.agreement_no,
          })),
      })),
    };
  });
}

export type EmployeeInput = {
  fullName: string;
  idKind: PersonIdKind;
  personId: string;
  birthDate: string;
  address: string;
  iban: string;
};

function employeeValues(
  keys: FieldKeys,
  co: string,
  input: Omit<EmployeeInput, 'idKind' | 'personId'>,
  today: string,
) {
  const name = input.fullName.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > 150) return { error: 'Въведете трите имена.' } as const;
  const birth = parseBirthDate(input.birthDate, today);
  if (!birth.ok) return { error: birth.error } as const;
  const address = input.address.trim();
  if (address.length > 300) return { error: 'Адресът е твърде дълъг.' } as const;
  let iban: string | null = null;
  if (input.iban.trim() !== '') {
    const p = parseIban(input.iban);
    if (!p.ok) return { error: p.error } as const;
    iban = p.value;
  }
  return {
    name,
    birth: birth.value,
    addressEnc: address === '' ? null : encryptField(keys, address, ctx.address(co)),
    ibanEnc: iban === null ? null : encryptField(keys, iban, ctx.iban(co)),
    ibanLast4: iban === null ? null : iban.slice(-4),
  } as const;
}

export async function createEmployee(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  input: EmployeeInput,
  today: string,
): Promise<Result<{ id: string }>> {
  const co = tenant.companyId;
  const pid = parsePersonId(input.idKind, input.personId);
  if (!pid.ok) return { ok: false, error: pid.error };
  const v = employeeValues(keys, co, input, today);
  if ('error' in v) return { ok: false, error: v.error };
  try {
    const id = await withTenant(pool, tenant, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO app.employee (office_id, company_id, full_name, id_kind, egn_enc, egn_index,
                                   birth_date, address_enc, iban_enc, iban_last4)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          tenant.officeId,
          co,
          v.name,
          input.idKind,
          encryptField(keys, pid.value, ctx.egn(co)),
          blindIndex(keys, pid.value, ctx.egn(co)),
          v.birth,
          v.addressEnc,
          v.ibanEnc,
          v.ibanLast4,
        ],
      );
      return r.rows[0]?.id ?? '';
    });
    return { ok: true, id };
  } catch (e) {
    return dbError(e);
  }
}

/** Name, date of birth, address, IBAN and the active flag; the ЕГН/ЛНЧ does not change. */
export async function updateEmployee(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  id: string,
  input: Omit<EmployeeInput, 'idKind' | 'personId'> & { isActive: boolean },
  today: string,
): Promise<Result> {
  const v = employeeValues(keys, tenant.companyId, input, today);
  if ('error' in v) return { ok: false, error: v.error };
  try {
    const n = await withTenant(
      pool,
      tenant,
      async (c) =>
        (
          await c.query(
            `UPDATE app.employee SET full_name = $2, birth_date = $3, address_enc = $4,
                  iban_enc = $5, iban_last4 = $6, is_active = $7 WHERE id = $1`,
            [id, v.name, v.birth, v.addressEnc, v.ibanEnc, v.ibanLast4, input.isActive],
          )
        ).rowCount,
    );
    return n === 1 ? { ok: true } : { ok: false, error: 'Служителят не е намерен.' };
  } catch (e) {
    return dbError(e);
  }
}

export type TermInput = {
  validFrom: string;
  positionName: string;
  positionCode: string;
  salary: string;
  hoursPerDay: string;
  /** НСОРЗ, чл. 12; empty or missing means 0. */
  seniorityPercent?: string;
  agreementNo: string;
};

function termValues(keys: FieldKeys, co: string, t: TermInput) {
  if (!isIsoDate(t.validFrom))
    return { error: 'Въведете дата, от която важат условията.' } as const;
  const name = t.positionName.trim();
  if (name.length < 1 || name.length > 150) return { error: 'Въведете длъжността.' } as const;
  const code = parsePositionCode(t.positionCode);
  if (!code.ok) return { error: code.error } as const;
  const salary = parseWage(t.salary);
  if (!salary.ok) return { error: salary.error } as const;
  const hours = parseHoursPerDay(t.hoursPerDay);
  if (!hours.ok) return { error: hours.error } as const;
  const seniority = parseSeniorityPercent(t.seniorityPercent ?? '');
  if (!seniority.ok) return { error: seniority.error } as const;
  if (t.agreementNo.trim().length > 30) return { error: 'Номерът е твърде дълъг.' } as const;
  return {
    validFrom: t.validFrom,
    name,
    code: code.value,
    salaryEnc: encryptField(keys, salary.value, ctx.salary(co)),
    hours: hours.value,
    seniority: seniority.value,
    agreementNo: t.agreementNo.trim(),
  } as const;
}

async function insertTerm(
  c: PoolClient,
  tenant: ReportTenant,
  contractId: string,
  v: Exclude<ReturnType<typeof termValues>, { error: string }>,
) {
  await c.query(
    `INSERT INTO app.contract_term (office_id, company_id, contract_id, valid_from, position_name,
                                    position_code, salary_enc, hours_per_day, agreement_no,
                                    seniority_percent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      tenant.officeId,
      tenant.companyId,
      contractId,
      v.validFrom,
      v.name,
      v.code,
      v.salaryEnc,
      v.hours,
      v.agreementNo,
      v.seniority,
    ],
  );
}

export type ContractInput = {
  number: string;
  signedOn: string;
  startDate: string;
  endDate: string | null;
} & (
  | { kind: 'labor'; term: Omit<TermInput, 'validFrom' | 'agreementNo'> }
  | { kind: 'civil'; subject: string; amount: string }
);

/** A contract; a labour contract gets its first terms from its start date, atomically. */
export async function createContract(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  employeeId: string,
  input: ContractInput,
): Promise<Result<{ id: string }>> {
  const co = tenant.companyId;
  const dateError = checkContractDates(input);
  if (dateError) return { ok: false, error: dateError };
  if (input.number.trim().length > 30) return { ok: false, error: 'Номерът е твърде дълъг.' };
  let subject = '';
  let amountEnc: string | null = null;
  let term: ReturnType<typeof termValues> | null = null;
  if (input.kind === 'civil') {
    subject = input.subject.trim();
    if (subject.length < 1 || subject.length > 500) {
      return { ok: false, error: 'Опишете какво се възлага.' };
    }
    const a = parseWage(input.amount);
    if (!a.ok) return { ok: false, error: a.error };
    amountEnc = encryptField(keys, a.value, ctx.amount(co));
  } else {
    term = termValues(keys, co, { ...input.term, validFrom: input.startDate, agreementNo: '' });
    if ('error' in term) return { ok: false, error: term.error };
  }
  try {
    const id = await withTenant(pool, tenant, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO app.employment_contract (office_id, company_id, employee_id, kind, number,
                                              signed_on, start_date, end_date, subject, amount_enc)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          tenant.officeId,
          co,
          employeeId,
          input.kind,
          input.number.trim(),
          input.signedOn,
          input.startDate,
          input.endDate,
          subject,
          amountEnc,
        ],
      );
      const contractId = r.rows[0]?.id ?? '';
      if (term && !('error' in term)) await insertTerm(c, tenant, contractId, term);
      return contractId;
    });
    return { ok: true, id };
  } catch (e) {
    if (e instanceof DatabaseError && e.code === '23503') {
      return { ok: false, error: 'Служителят не е намерен.' };
    }
    return dbError(e);
  }
}

/** An additional agreement: new terms from a date. */
export async function addContractTerm(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  contractId: string,
  input: TermInput,
): Promise<Result> {
  const v = termValues(keys, tenant.companyId, input);
  if ('error' in v) return { ok: false, error: v.error };
  try {
    await withTenant(pool, tenant, (c) => insertTerm(c, tenant, contractId, v));
    return { ok: true };
  } catch (e) {
    if (e instanceof DatabaseError && e.code === '23505') {
      return { ok: false, error: 'Вече има условия от тази дата.' };
    }
    if (e instanceof DatabaseError && e.code === '23503') {
      return { ok: false, error: 'Договорът не е намерен.' };
    }
    return dbError(e);
  }
}

export async function terminateContract(
  pool: Pool,
  tenant: ReportTenant,
  contractId: string,
  terminatedOn: string,
  basis: string,
): Promise<Result> {
  if (!isIsoDate(terminatedOn)) return { ok: false, error: 'Въведете дата на прекратяване.' };
  const b = basis.trim();
  if (b.length < 1 || b.length > 200) {
    return { ok: false, error: 'Въведете основанието за прекратяване.' };
  }
  try {
    const n = await withTenant(
      pool,
      tenant,
      async (c) =>
        (
          await c.query(
            `UPDATE app.employment_contract SET terminated_on = $2, termination_basis = $3
           WHERE id = $1 AND terminated_on IS NULL AND start_date <= $2`,
            [contractId, terminatedOn, b],
          )
        ).rowCount,
    );
    return n === 1
      ? { ok: true }
      : { ok: false, error: 'Договорът е прекратен или датата е преди началото му.' };
  } catch (e) {
    return dbError(e);
  }
}
