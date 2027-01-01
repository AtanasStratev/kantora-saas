import { can, formatAmount, formatDate, formatIban, PERSON_ID_LABEL } from '@kantora/domain';
import { employee, type Contract } from '@kantora/db';
import Link from '@/components/Link';
import { notFound } from 'next/navigation';
import { Badge, EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { EditEmployeeForm, EndContractForm, NewContractForm, NewTermForm } from '../forms';
import { PayPreviewSection } from './pay-preview';
import { AbsencesSection } from './absences-section';
import { ChildReliefSection } from './child-relief-section';
import { CivilPaymentsSection, CivilPreviewSection } from './civil-section';
import { todaySofia } from '@/lib/fx/rates';
import { allowed } from '@/lib/allowed';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function contractTitle(k: Contract) {
  const kind = k.kind === 'labor' ? 'Трудов договор' : 'Граждански договор';
  return `${kind}${k.number ? ` № ${k.number}` : ''} от ${formatDate(k.signedOn)}`;
}

function Period({ k }: { k: Contract }) {
  return (
    <p className="text-sm text-fg-muted">
      От {formatDate(k.startDate)} {k.endDate ? `до ${formatDate(k.endDate)}` : '(безсрочен)'}
      {k.terminatedOn ? (
        <>
          {' '}
          · <Badge kind="locked">прекратен на {formatDate(k.terminatedOn)}</Badge> (
          {k.terminationBasis})
        </>
      ) : null}
    </p>
  );
}

/** One employee: personal data, contracts and their terms by date (ADR-0044). */
export default async function EmployeePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ contract?: string; month?: string; civil?: string }>;
}) {
  const { id } = await params;
  const q = await searchParams;
  const month = /^\d{4}-\d{2}$/.test(q.month ?? '') ? (q.month ?? '') : todaySofia().slice(0, 7);
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
  }
  if (!allowed(role, 'payroll.view')) {
    return (
      <EmptyState
        title="Нямате достъп до ТРЗ"
        next="Данните за служителите виждат само ТРЗ и собственикът на кантората."
      />
    );
  }
  if (!UUID.test(id)) notFound();
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const e = await employee(appPool, tenant, fieldKeys(), id);
  if (!e) notFound();
  const canEdit = can(role, 'payroll.edit');

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <section>
        <p className="mb-1 text-sm">
          <Link href="/payroll/employees" className="text-accent underline">
            Служители
          </Link>
        </p>
        <h1 className="mb-1 text-xl font-semibold">{e.fullName}</h1>
        <dl className="mb-6 grid grid-cols-[10rem_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-fg-muted">{PERSON_ID_LABEL[e.idKind]}</dt>
          <dd className="tabular-nums">{e.personId}</dd>
          <dt className="text-fg-muted">Дата на раждане</dt>
          <dd>{formatDate(e.birthDate)}</dd>
          <dt className="text-fg-muted">Адрес</dt>
          <dd>{e.address || '—'}</dd>
          <dt className="text-fg-muted">IBAN</dt>
          <dd className="tabular-nums">{e.iban ? formatIban(e.iban) : '—'}</dd>
          <dt className="text-fg-muted">Състояние</dt>
          <dd>{e.isActive ? 'активен' : 'неактивен'}</dd>
        </dl>

        {e.contracts.some((k) => k.kind === 'labor') ? (
          <ChildReliefSection tenant={tenant} employeeId={e.id} canEdit={canEdit} />
        ) : null}

        <h2 className="mb-2 font-semibold">Договори</h2>
        {e.contracts.length === 0 ? (
          <p className="text-sm text-fg-muted">Още няма договори.</p>
        ) : (
          e.contracts.map((k) => (
            <section
              key={k.id}
              aria-label={contractTitle(k)}
              className="mb-6 rounded border border-line p-3"
            >
              <h3 className="font-medium">{contractTitle(k)}</h3>
              <Period k={k} />
              {k.kind === 'civil' ? (
                <p className="mt-2 text-sm">
                  {k.subject} · възнаграждение{' '}
                  <span className="tabular-nums">{formatAmount(k.amount ?? '0')} €</span>
                </p>
              ) : (
                <table className="mt-2 w-full border-collapse text-sm" aria-label="Условия по дата">
                  <thead>
                    <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                      <th className="px-2 py-1 font-normal">В сила от</th>
                      <th className="px-2 py-1 font-normal">Длъжност</th>
                      <th className="px-2 py-1 font-normal">НКПД</th>
                      <th className="px-2 py-1 text-right font-normal">Заплата (€)</th>
                      <th className="px-2 py-1 text-right font-normal">Часа</th>
                      <th className="px-2 py-1 text-right font-normal">Клас (%)</th>
                      <th className="px-2 py-1 font-normal">Основание</th>
                    </tr>
                  </thead>
                  <tbody>
                    {k.terms.map((t) => (
                      <tr key={t.id} className="border-b border-line">
                        <td className="px-2 py-1">{formatDate(t.validFrom)}</td>
                        <td className="px-2 py-1">{t.positionName}</td>
                        <td className="px-2 py-1 tabular-nums">{t.positionCode}</td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {formatAmount(t.salary)}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">{t.hoursPerDay}</td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {formatAmount(t.seniorityPercent)}
                        </td>
                        <td className="px-2 py-1">
                          {t.agreementNo ? `ДС ${t.agreementNo}` : 'договорът'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {k.kind === 'labor' ? (
                <AbsencesSection tenant={tenant} contract={k} canEdit={canEdit} />
              ) : (
                <CivilPaymentsSection tenant={tenant} contract={k} canEdit={canEdit} />
              )}
              {k.kind === 'labor' ? (
                <p className="mt-2 text-sm">
                  <Link
                    className="text-accent underline"
                    href={`/payroll/items?month=${month}&contract=${k.id}`}
                  >
                    Добавки и удръжки
                  </Link>
                </p>
              ) : null}
              {k.kind === 'labor' ? (
                <PayPreviewSection
                  tenant={tenant}
                  employeeId={e.id}
                  contractId={k.id}
                  month={month}
                  open={q.contract === k.id}
                />
              ) : null}
              {canEdit && !k.terminatedOn ? (
                <div className="mt-3 grid gap-4 md:grid-cols-2">
                  {k.kind === 'labor' ? (
                    <details>
                      <summary className="cursor-pointer text-sm text-accent">
                        Допълнително споразумение
                      </summary>
                      <div className="mt-2">
                        <NewTermForm contractId={k.id} />
                      </div>
                    </details>
                  ) : null}
                  <details>
                    <summary className="cursor-pointer text-sm text-accent">Прекратяване</summary>
                    <div className="mt-2">
                      <EndContractForm contractId={k.id} />
                    </div>
                  </details>
                </div>
              ) : null}
            </section>
          ))
        )}
        {e.contracts.some((k) => k.kind === 'civil') ? (
          <CivilPreviewSection
            tenant={tenant}
            employeeId={e.id}
            month={month}
            open={q.civil === '1'}
          />
        ) : null}
      </section>
      {canEdit ? (
        <aside className="flex flex-col gap-6">
          <section aria-labelledby="new-contract">
            <h2 id="new-contract" className="mb-3 font-semibold">
              Нов договор
            </h2>
            <NewContractForm employeeId={e.id} />
          </section>
          <section aria-labelledby="personal">
            <h2 id="personal" className="mb-3 font-semibold">
              Лични данни
            </h2>
            <EditEmployeeForm
              e={{
                id: e.id,
                fullName: e.fullName,
                birthDate: e.birthDate,
                address: e.address,
                iban: e.iban,
                isActive: e.isActive,
              }}
            />
          </section>
        </aside>
      ) : null}
    </div>
  );
}
