import {
  can,
  isIsoDate,
  isRole,
  saftAnnualFileName,
  saftMonthlyFileName,
  saftOnDemandFileName,
  type SaftIssue,
} from '@kantora/domain';
import {
  checkSaftFile,
  saftAnnualReadiness,
  saftCompanyProfile,
  saftOnDemandReadiness,
  saftReadinessFor,
  saftVersionOn,
  withTenant,
} from '@kantora/db';
import Link from 'next/link';
import { Button, EmptyState, Field } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { SAFT_SOFTWARE } from '@/lib/saft';
import type { SaftProfileInput } from '../saft-actions';
import { SaftProfileForm } from './forms';

const pad = (n: number) => String(n).padStart(2, '0');

function Issues({ issues }: { issues: SaftIssue[] }) {
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  return (
    <>
      <p className="mb-2 text-sm">
        {errors.length} {errors.length === 1 ? 'пречка' : 'пречки'} за генериране, {warnings.length}{' '}
        {warnings.length === 1 ? 'предупреждение' : 'предупреждения'}.
      </p>
      <ul className="mb-3 max-h-64 overflow-auto text-sm">
        {[...errors, ...warnings].map((i, n) => (
          <li key={n} className="flex gap-2 border-t border-line py-1">
            <span className={i.severity === 'error' ? 'text-negative' : 'text-warning'}>
              {i.severity === 'error' ? 'Пречка' : 'Внимание'}
            </span>
            {i.href ? (
              <Link href={i.href} className="underline">
                {i.message}
              </Link>
            ) : (
              <span>{i.message}</span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

type Check = Awaited<ReturnType<typeof checkSaftFile>>;

/**
 * The result of "Провери файла" (step 8, ADR-0060): the file generated in memory and
 * checked against the NRA schema and the business rules of the package.
 */
function CheckResult({ check, id }: { check: Check | null; id: string }) {
  if (!check) return null;
  if (!check.ok) {
    return (
      <div role="status" id={id} className="mb-3 text-sm">
        <p className="mb-1 font-medium">Файлът не е генериран: първо отстранете пречките.</p>
        <Issues issues={check.issues} />
      </div>
    );
  }
  const kb = (check.bytes / 1024).toFixed(1).replace('.', ',');
  const facts = `${check.fileName}, ${kb} KB, SHA-256 ${check.sha256.slice(0, 12)}…`;
  if (check.issues.length === 0) {
    return (
      <p role="status" id={id} className="mb-3 text-sm text-positive">
        Проверен: отговаря на схемата на НАП (XSD, версия {check.version}) и на правилата на пакета.{' '}
        <span className="text-fg-muted">{facts}</span>
      </p>
    );
  }
  const n = check.schemaFindings + check.ruleFindings;
  return (
    <div role="status" id={id} className="mb-3 text-sm">
      <p className="mb-1">
        <span className="font-medium text-negative">
          {n} {n === 1 ? 'несъответствие' : 'несъответствия'}
        </span>{' '}
        — схема на НАП: {check.schemaFindings}, правила на пакета: {check.ruleFindings}.{' '}
        <span className="text-fg-muted">{facts}</span>
      </p>
      <ul className="max-h-80 overflow-auto">
        {check.issues.map((i, k) => (
          <li key={k} className="flex gap-2 border-t border-line py-1">
            <span
              className="shrink-0 font-mono text-xs text-fg-muted"
              title="Правило от пакета на НАП"
            >
              {i.code}
            </span>
            {i.href ? (
              <Link href={i.href} className="underline">
                {i.message}
              </Link>
            ) : (
              <span>{i.message}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CheckLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="ml-3 inline-block rounded border border-line-strong px-3 py-1.5 text-sm font-medium text-fg"
      aria-label={label}
    >
      Провери файла
    </Link>
  );
}

/**
 * The SAF-T files of the selected period: the monthly file (phase 8 step 5, ADR-0057) and
 * the annual file with the fixed assets of the period's year (step 6, ADR-0058).
 */
const bgDate = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

export default async function SaftPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; check?: string }>;
}) {
  const query = await searchParams;
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company || !ctx.period) {
    return (
      <EmptyState title="Изберете фирма и период" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />
    );
  }
  if (!isRole(role) || !can(role, 'accounting.view')) {
    return (
      <EmptyState
        title="Нямате достъп до счетоводството"
        next="Обърнете се към собственика на кантората."
      />
    );
  }
  const period = ctx.period;
  const from = `${period.year}-${pad(period.month)}-01`;
  const to = `${period.year}-${pad(period.month)}-${pad(new Date(Date.UTC(period.year, period.month, 0)).getUTCDate())}`;
  // The file on request: the period asked by the revenue authority; the selected month by default.
  const odFrom = query.from && isIsoDate(query.from) ? query.from : from;
  const odTo = query.to && isIsoDate(query.to) ? query.to : to;

  const data = await withTenant(
    appPool,
    { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id },
    async (c) => {
      const version = await saftVersionOn(c, from);
      const profile = await saftCompanyProfile(c);
      const eik = (
        await c.query<{ eik: string | null }>(
          'SELECT eik FROM app.company WHERE id = app.current_company_id()',
        )
      ).rows[0]?.eik;
      const latest = (
        await c.query<{ version: string }>(
          'SELECT version FROM app.saft_nomenclature_set ORDER BY valid_from DESC LIMIT 1',
        )
      ).rows[0]?.version;
      const nom = async (kind: string) =>
        latest
          ? (
              await c.query<{ code: string; name: string }>(
                `SELECT code, name FROM app.saft_nomenclature WHERE version = $1 AND kind = $2
                 ORDER BY ${kind === 'region' ? 'code' : 'name'}`,
                [latest, kind],
              )
            ).rows
          : [];
      const regions = (await nom('region')).map((r) => ({
        code: r.code,
        name: `${r.code} ${r.name}`,
      }));
      // The NRA country list has English names only; the code comes first.
      const countries = (await nom('country'))
        .filter((r) => r.code !== 'BG')
        .map((r) => ({ code: r.code, name: `${r.code} ${r.name}` }));
      const readiness = version ? await saftReadinessFor(c, from, to) : null;
      const annual = await saftAnnualReadiness(c, period.year);
      const onDemand = await saftOnDemandReadiness(c, odFrom, odTo);
      return { version, profile, eik, regions, countries, readiness, annual, onDemand };
    },
  );

  const { version, profile, eik, regions, countries, readiness, annual, onDemand } = data;

  // "Провери файла": the same snapshot generation as the download, kept in memory only.
  const checkKind =
    query.check === 'monthly' || query.check === 'annual' || query.check === 'ondemand'
      ? query.check
      : null;
  const check = checkKind
    ? await withTenant(
        appPool,
        { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id },
        (c) => {
          const common = {
            keys: fieldKeys(),
            companyId: ctx.company?.id ?? '',
            software: SAFT_SOFTWARE,
          };
          if (checkKind === 'annual') {
            return checkSaftFile(c, { ...common, kind: 'annual', year: period.year });
          }
          if (checkKind === 'ondemand') {
            return checkSaftFile(c, { ...common, kind: 'ondemand', from: odFrom, to: odTo });
          }
          return checkSaftFile(c, {
            ...common,
            kind: 'monthly',
            year: period.year,
            month: period.month,
          });
        },
        { snapshot: true },
      )
    : null;
  const canEdit = can(role, 'company.edit');
  const errors = readiness?.issues.filter((i) => i.severity === 'error') ?? [];
  const annualErrors = annual.issues.filter((i) => i.severity === 'error');
  const onDemandErrors = onDemand.issues.filter((i) => i.severity === 'error');
  const initial: SaftProfileInput = {
    street: profile?.street ?? '',
    number: profile?.number ?? '',
    city: profile?.city ?? '',
    postalCode: profile?.postalCode ?? '',
    region: profile?.region ?? '',
    contactFirstName: profile?.contactFirstName ?? '',
    contactLastName: profile?.contactLastName ?? '',
    contactPhone: profile?.contactPhone ?? '',
    contactEmail: profile?.contactEmail ?? '',
    groupStatus: profile?.groupStatus ?? '5',
    parentKind: profile?.parentNameForeign ? 'foreign' : 'bg',
    parentNameBg: profile?.parentNameBg ?? '',
    parentEikBg: profile?.parentEikBg ?? '',
    parentNameForeign: profile?.parentNameForeign ?? '',
    parentNameForeignLatin: profile?.parentNameForeignLatin ?? '',
    parentCountry: profile?.parentCountry ?? '',
  };
  const monthLabel = `${pad(period.month)}.${period.year}`;

  return (
    <div className="max-w-4xl">
      <h1 className="mb-1 text-xl font-semibold">SAF-T — {ctx.company.name}</h1>
      <p className="mb-4 text-sm text-fg-muted">
        Стандартният одитен файл за данъчни цели. Месечният файл за {monthLabel}: главна книга,
        контрагенти, фактури по дневниците по ДДС и плащания; годишният файл: дълготрайните активи и
        движенията им за годината; файлът при поискване: наличностите и движенията на стоките.
        Кодовете на сметките се задават в{' '}
        <Link href="/accounts/saft" className="text-accent underline">
          съпоставянето със SAF-T
        </Link>
        . „Провери файла“ го генерира и го проверява срещу схемата на НАП и правилата на пакета;
        всяко несъответствие води към документа, сметката или контрагента, които да се поправят.
      </p>

      <section aria-labelledby="file" className="mb-6 rounded border border-line p-3">
        <h2 id="file" className="mb-2 font-semibold">
          Файл за {monthLabel}
        </h2>
        {!version ? (
          <p className="text-sm">
            За {monthLabel} няма заредена версия на SAF-T. Месечният файл се подава за периодите от
            влизането в сила на версията, заредена в програмата.
          </p>
        ) : (
          <>
            {readiness && readiness.issues.length > 0 ? (
              <Issues issues={readiness.issues} />
            ) : (
              <p className="mb-3 text-sm text-positive">Нищо не липсва за този период.</p>
            )}
            {errors.length === 0 && eik ? (
              <p>
                <a
                  href={`/saft-export?year=${period.year}&month=${period.month}`}
                  className="inline-block rounded bg-accent px-3 py-1.5 text-accent-fg"
                  download
                >
                  Изтегли {saftMonthlyFileName(eik, period.year, period.month)}
                </a>
                <span className="ml-2 text-sm text-fg-muted">версия {version}</span>
                <CheckLink
                  href="/saft?check=monthly#file"
                  label={`Провери файла за ${monthLabel}`}
                />
              </p>
            ) : (
              <p className="text-sm text-fg-muted">
                Файлът може да се изтегли, след като пречките са отстранени.
              </p>
            )}
            <div className="mt-3">
              <CheckResult check={checkKind === 'monthly' ? check : null} id="check-monthly" />
            </div>
          </>
        )}
      </section>

      <section aria-labelledby="annual" className="mb-6 rounded border border-line p-3">
        <h2 id="annual" className="mb-1 font-semibold">
          Годишен файл за {period.year} (активи)
        </h2>
        <p className="mb-2 text-sm text-fg-muted">
          Дълготрайните активи, заведени през годината, с отчетните и данъчните им стойности и
          движенията им (придобиване, амортизация, отписване). Подава се в срока за годишната
          данъчна декларация.
        </p>
        {annual.issues.length > 0 ? (
          <Issues issues={annual.issues} />
        ) : (
          <p className="mb-3 text-sm text-positive">Нищо не липсва за {period.year} г.</p>
        )}
        {annualErrors.length === 0 && eik && annual.version ? (
          <p>
            <a
              href={`/saft-export?kind=annual&year=${period.year}`}
              className="inline-block rounded bg-accent px-3 py-1.5 text-accent-fg"
              download
            >
              Изтегли {saftAnnualFileName(eik, period.year)}
            </a>
            <span className="ml-2 text-sm text-fg-muted">версия {annual.version}</span>
            <CheckLink
              href="/saft?check=annual#annual"
              label={`Провери файла — годишен за ${period.year}`}
            />
          </p>
        ) : (
          <p className="text-sm text-fg-muted">
            Файлът може да се изтегли, след като пречките са отстранени.
          </p>
        )}
        <div className="mt-3">
          <CheckResult check={checkKind === 'annual' ? check : null} id="check-annual" />
        </div>
      </section>

      <section aria-labelledby="ondemand" className="mb-6 rounded border border-line p-3">
        <h2 id="ondemand" className="mb-1 font-semibold">
          Файл при поискване (склад)
        </h2>
        <p className="mb-2 text-sm text-fg-muted">
          Наличностите по складове в началото и в края на периода и движенията на стоките за
          периода, поискан от органа по приходите. Данните са от раздел{' '}
          <Link href="/stock" className="text-accent underline">
            Склад
          </Link>
          .
        </p>
        <form
          method="get"
          className="mb-2 flex flex-wrap items-end gap-3"
          aria-label="Период на файла при поискване"
        >
          <Field label="От дата" id="from" type="date" defaultValue={odFrom} required />
          <Field label="До дата" id="to" type="date" defaultValue={odTo} required />
          <div className="mb-3">
            <Button type="submit" variant="secondary" inline>
              Провери периода
            </Button>
          </div>
        </form>
        {onDemand.issues.length > 0 ? (
          <Issues issues={onDemand.issues} />
        ) : (
          <p className="mb-3 text-sm text-positive">
            Нищо не липсва за {bgDate(odFrom)}–{bgDate(odTo)}.
          </p>
        )}
        {onDemandErrors.length === 0 && eik && onDemand.version ? (
          <p>
            <a
              href={`/saft-export?kind=ondemand&from=${odFrom}&to=${odTo}`}
              className="inline-block rounded bg-accent px-3 py-1.5 text-accent-fg"
              download
            >
              Изтегли {saftOnDemandFileName(eik, odFrom, odTo)}
            </a>
            <span className="ml-2 text-sm text-fg-muted">версия {onDemand.version}</span>
            <CheckLink
              href={`/saft?check=ondemand&from=${odFrom}&to=${odTo}#ondemand`}
              label="Провери файла — при поискване"
            />
          </p>
        ) : (
          <p className="text-sm text-fg-muted">
            Файлът може да се изтегли, след като пречките са отстранени.
          </p>
        )}
        <div className="mt-3">
          <CheckResult check={checkKind === 'ondemand' ? check : null} id="check-ondemand" />
        </div>
      </section>

      <section aria-labelledby="company-h" id="company" className="rounded border border-line p-3">
        <h2 id="company-h" className="mb-1 font-semibold">
          Данни за заглавната част
        </h2>
        <p className="mb-3 text-sm text-fg-muted">
          ЕИК, наименованието, ДДС номерът и банковите сметки се вземат от данните на фирмата и от
          раздел{' '}
          <Link href="/bank" className="text-accent underline">
            Банка
          </Link>
          .
        </p>
        <SaftProfileForm
          initial={initial}
          regions={regions}
          countries={countries}
          canEdit={canEdit}
        />
      </section>
    </div>
  );
}
