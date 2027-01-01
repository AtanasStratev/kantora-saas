'use server';
import {
  deleteChildReliefDeclaration,
  saveChildReliefDeclaration,
  approveTaxEqualisation,
  calculateTaxEqualisation,
  deleteTaxEqualisationDraft,
  postTaxEqualisation,
  saveEqualisationInput,
  type EqualisationProblem,
  postPayrollRun,
  savePayrollPostingSettings,
  approvePayrollRun,
  calculatePayrollRun,
  deletePayrollDraft,
  type RunProblem,
  addAbsence,
  addCivilPayment,
  addPayrollItem,
  deletePayrollItem,
  endPayrollItem,
  deleteCivilPayment,
  addContractTerm,
  deleteAbsence,
  setAnnualLeaveDays,
  setLeaveEntitlement,
  createContract,
  createEmployee,
  savePayrollSetting,
  terminateContract,
  updateEmployee,
} from '@kantora/db';
import { EqualisationInput, POSTING_ROLES, type PostingRole } from '@kantora/domain';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { todaySofia } from '@/lib/fx/rates';

/**
 * Employees and contracts (docs/phase7-plan.md step 2, ADR-0044): owner and payroll only.
 * Personal data are encrypted in @kantora/db before the database and never logged; the
 * errors returned here carry no personal data.
 */
type Result = { error?: undefined; id?: string } | { error: string };

const text = (max: number) => z.string().max(max);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Въведете дата.');

const EmployeeInput = z.object({
  fullName: text(200),
  idKind: z.enum(['egn', 'lnch']),
  personId: text(20),
  birthDate: text(10),
  address: text(400),
  iban: text(60),
});

export async function addEmployee(input: z.input<typeof EmployeeInput>): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = EmployeeInput.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const r = await createEmployee(appPool, scope.tenant, fieldKeys(), p.data, todaySofia());
  return r.ok ? { id: r.id } : { error: r.error };
}

const EmployeeUpdate = EmployeeInput.omit({ idKind: true, personId: true }).extend({
  id: z.uuid(),
  isActive: z.boolean(),
});

export async function saveEmployee(input: z.input<typeof EmployeeUpdate>): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = EmployeeUpdate.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const { id, ...rest } = p.data;
  const r = await updateEmployee(appPool, scope.tenant, fieldKeys(), id, rest, todaySofia());
  return r.ok ? {} : { error: r.error };
}

const Term = z.object({
  positionName: text(200),
  positionCode: text(20),
  salary: text(30),
  hoursPerDay: text(5),
  seniorityPercent: text(10),
});

const ContractInput = z.object({
  employeeId: z.uuid(),
  kind: z.enum(['labor', 'civil']),
  number: text(40),
  signedOn: text(10),
  startDate: text(10),
  endDate: text(10),
  term: Term,
  subject: text(600),
  amount: text(30),
});

export async function addContract(input: z.input<typeof ContractInput>): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = ContractInput.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const d = p.data;
  const base = {
    number: d.number,
    signedOn: d.signedOn,
    startDate: d.startDate,
    endDate: d.endDate === '' ? null : d.endDate,
  };
  const r = await createContract(
    appPool,
    scope.tenant,
    fieldKeys(),
    d.employeeId,
    d.kind === 'labor'
      ? { ...base, kind: 'labor', term: d.term }
      : { ...base, kind: 'civil', subject: d.subject, amount: d.amount },
  );
  return r.ok ? { id: r.id } : { error: r.error };
}

const TermInput = Term.extend({ contractId: z.uuid(), validFrom: text(10), agreementNo: text(40) });

export async function addTerm(input: z.input<typeof TermInput>): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = TermInput.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const { contractId, ...term } = p.data;
  const r = await addContractTerm(appPool, scope.tenant, fieldKeys(), contractId, term);
  return r.ok ? {} : { error: r.error };
}

const Settings = z.object({ activityRow: text(5), kidDivision: text(5) });

export async function savePayrollSettings(input: z.input<typeof Settings>): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = Settings.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const r = await savePayrollSetting(appPool, scope.tenant, p.data);
  return r.ok ? {} : { error: r.error };
}

const Termination = z.object({ contractId: z.uuid(), date, basis: text(250) });

export async function endContract(input: z.input<typeof Termination>): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = Termination.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const r = await terminateContract(
    appPool,
    scope.tenant,
    p.data.contractId,
    p.data.date,
    p.data.basis,
  );
  return r.ok ? {} : { error: r.error };
}

const AbsenceInput = z.object({
  contractId: z.uuid(),
  kind: text(20),
  from: text(10),
  to: text(10),
  continuesPrevious: z.boolean(),
  documentNo: text(60),
});

/** Leave and sick days (ADR-0047). */
export async function addAbsenceEntry(input: z.input<typeof AbsenceInput>): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = AbsenceInput.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const { contractId, ...rest } = p.data;
  const r = await addAbsence(appPool, scope.tenant, contractId, rest);
  return r.ok ? { id: r.id } : { error: r.error };
}

export async function removeAbsence(id: string): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалидни данни.' };
  const r = await deleteAbsence(appPool, scope.tenant, id);
  return r.ok ? {} : { error: r.error };
}

const AnnualLeave = z.object({ contractId: z.uuid(), days: text(5) });

export async function saveAnnualLeave(input: z.input<typeof AnnualLeave>): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = AnnualLeave.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const r = await setAnnualLeaveDays(
    appPool,
    scope.tenant,
    p.data.contractId,
    p.data.days,
    todaySofia(),
  );
  return r.ok ? {} : { error: r.error };
}

const Entitlement = z.object({
  contractId: z.uuid(),
  year: text(5),
  days: text(5),
  basis: text(300),
});

export async function saveEntitlement(input: z.input<typeof Entitlement>): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = Entitlement.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const { contractId, ...rest } = p.data;
  const r = await setLeaveEntitlement(appPool, scope.tenant, contractId, rest);
  return r.ok ? {} : { error: r.error };
}

const CivilPaymentInput = z.object({
  contractId: z.uuid(),
  paidOn: text(10),
  amount: text(30),
  insuredElsewhere: z.boolean(),
  otherInsurableIncome: text(30),
  selfInsuredDeclared: z.boolean(),
  withholdQ4: z.boolean(),
  documentNo: text(60),
});

/** Payments under civil contracts (ADR-0048); the amounts are encrypted in @kantora/db. */
export async function addCivilPaymentEntry(
  input: z.input<typeof CivilPaymentInput>,
): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = CivilPaymentInput.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const { contractId, ...rest } = p.data;
  const r = await addCivilPayment(appPool, scope.tenant, fieldKeys(), contractId, rest);
  return r.ok ? { id: r.id } : { error: r.error };
}

export async function removeCivilPayment(id: string): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалидни данни.' };
  const r = await deleteCivilPayment(appPool, scope.tenant, id);
  return r.ok ? {} : { error: r.error };
}

const ItemMonth = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
const ItemInput = z.object({
  contractId: z.uuid(),
  kind: text(40),
  amount: text(30),
  note: text(300),
  month: ItemMonth,
  recurring: z.boolean(),
  toMonth: z.union([ItemMonth, z.literal('')]),
});

/** Additions and deductions (ADR-0081); the amount and the note are encrypted in @kantora/db. */
export async function addItem(input: z.input<typeof ItemInput>): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = ItemInput.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const r = await addPayrollItem(appPool, scope.tenant, fieldKeys(), p.data);
  return r.ok ? { id: r.id } : { error: r.error };
}

export async function stopItem(id: string, lastMonth: string): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success || !ItemMonth.safeParse(lastMonth).success) {
    return { error: 'Невалидни данни.' };
  }
  const r = await endPayrollItem(appPool, scope.tenant, id, lastMonth);
  return r.ok ? {} : { error: r.error };
}

export async function removeItem(id: string): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалидни данни.' };
  const r = await deletePayrollItem(appPool, scope.tenant, id);
  return r.ok ? {} : { error: r.error };
}

const RunInput = z.object({
  year: z.number().int().min(2026).max(2100),
  month: z.number().int().min(1).max(12),
  reason: text(300),
});

/** The payroll register (ADR-0049): calculate, approve, delete a draft. */
export async function calculateRun(
  input: z.input<typeof RunInput>,
): Promise<Result | { error: string; problems: RunProblem[] }> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = RunInput.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const r = await calculatePayrollRun(
    appPool,
    scope.tenant,
    fieldKeys(),
    p.data.year,
    p.data.month,
    p.data.reason,
  );
  if (r.ok) return { id: r.id };
  return r.problems ? { error: r.error, problems: r.problems } : { error: r.error };
}

export async function approveRun(id: string): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалидни данни.' };
  const r = await approvePayrollRun(appPool, scope.tenant, fieldKeys(), id);
  return r.ok ? {} : { error: r.error };
}

export async function deleteRunDraft(id: string): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалидни данни.' };
  const r = await deletePayrollDraft(appPool, scope.tenant, id);
  return r.ok ? {} : { error: r.error };
}

const PostingSettingsInput = z.object(
  Object.fromEntries(POSTING_ROLES.map((r) => [r, z.union([z.uuid(), z.literal('')])])) as Record<
    PostingRole,
    z.ZodUnion<[z.ZodUUID, z.ZodLiteral<''>]>
  >,
);

/** Posting the register (ADR-0050): accountants with posting rights. */
export async function savePostingSettings(
  input: z.input<typeof PostingSettingsInput>,
): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const p = PostingSettingsInput.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const r = await savePayrollPostingSettings(appPool, scope.tenant, p.data);
  return r.ok ? {} : { error: r.error };
}

export async function postRun(id: string): Promise<Result & { number?: number }> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалидни данни.' };
  const r = await postPayrollRun(appPool, scope.tenant, id);
  return r.ok ? { number: r.number } : { error: r.error };
}

/** Annual tax equalisation (ADR-0051): owner and payroll calculate; accountants post. */
const Year = z.number().int().min(2026).max(2100);

export async function saveEqualisationData(input: {
  year: number;
  employeeId: string;
  data: z.input<typeof EqualisationInput>;
}): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = z
    .object({ year: Year, employeeId: z.uuid(), data: EqualisationInput })
    .safeParse(input);
  if (!p.success) return { error: 'Невалидни данни: проверете сумите и датата.' };
  const r = await saveEqualisationInput(
    appPool,
    scope.tenant,
    fieldKeys(),
    p.data.year,
    p.data.employeeId,
    p.data.data,
  );
  return r.ok ? {} : { error: r.error };
}

export async function calculateEqualisation(input: {
  year: number;
  reason: string;
}): Promise<Result | { error: string; problems: EqualisationProblem[] }> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = z.object({ year: Year, reason: z.string().max(300) }).safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const r = await calculateTaxEqualisation(
    appPool,
    scope.tenant,
    fieldKeys(),
    p.data.year,
    p.data.reason,
  );
  if (r.ok) return { id: r.id };
  return r.problems ? { error: r.error, problems: r.problems } : { error: r.error };
}

export async function approveEqualisation(id: string): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалидни данни.' };
  const r = await approveTaxEqualisation(appPool, scope.tenant, fieldKeys(), id);
  return r.ok ? {} : { error: r.error };
}

export async function deleteEqualisationDraft(id: string): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалидни данни.' };
  const r = await deleteTaxEqualisationDraft(appPool, scope.tenant, id);
  return r.ok ? {} : { error: r.error };
}

export async function postEqualisation(id: string): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалидни данни.' };
  const r = await postTaxEqualisation(appPool, scope.tenant, id);
  return r.ok ? {} : { error: r.error };
}

/** Advance relief for children (ADR-0052). */
export async function saveChildRelief(input: {
  employeeId: string;
  declaredOn: string;
  children: number;
  disabledChildren: number;
}): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = z
    .object({
      employeeId: z.uuid(),
      declaredOn: z.iso.date(),
      children: z.number().int().min(0).max(3),
      disabledChildren: z.number().int().min(0).max(9),
    })
    .safeParse(input);
  if (!p.success) return { error: 'Въведете датата на декларацията и броя деца.' };
  const { employeeId, ...rest } = p.data;
  const r = await saveChildReliefDeclaration(appPool, scope.tenant, employeeId, rest);
  return r.ok ? {} : { error: r.error };
}

export async function removeChildRelief(input: {
  employeeId: string;
  year: number;
}): Promise<Result> {
  const scope = await companyScope('payroll.edit');
  if ('error' in scope) return { error: scope.error };
  const p = z.object({ employeeId: z.uuid(), year: Year }).safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const r = await deleteChildReliefDeclaration(
    appPool,
    scope.tenant,
    p.data.employeeId,
    p.data.year,
  );
  return r.ok ? {} : { error: r.error };
}
