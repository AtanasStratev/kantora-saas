import {
  can,
  isIsoDate,
  saftAnnualFileName,
  saftMonthlyFileName,
  saftOnDemandFileName,
  type SaftIssue,
} from '@kantora/domain';
import {
  checkSaftFile,
  logSaftFile,
  saftAnnualReadiness,
  saftFileHistory,
  saftPeriodLock,
  saftCompanyProfile,
  saftOnDemandReadiness,
  saftReadinessFor,
  saftVersionOn,
  withTenant,
  type SaftFileLogRow,
  type SaftPeriodLock,
} from '@kantora/db';
import Link from '@/components/Link';
import { Button, EmptyState, Field } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { SAFT_SOFTWARE } from '@/lib/saft';
import type { SaftProfileInput } from '../saft-actions';
import { SaftProfileForm } from './forms';
import { allowed } from '@/lib/allowed';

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

/** Warning before the download: a file of an open period can change after it is given. */
function LockWarning({ lock }: { lock: SaftPeriodLock }) {
  if (lock.locked) return null;
  const n = lock.open.length;
  const which =
    n === 0
      ? 'Периодът няма заключени месеци'
      : n === 1
        ? `Месец ${lock.open[0] ?? ''} не е заключен`
        : n <= 3
          ? `Месеци ${lock.open.join(', ')} не са заключени`
          : `${n} месеца (${lock.open[0] ?? ''}–${lock.open[n - 1] ?? ''}) не са заключени`;
  return (
    <p role="note" className="mb-3 rounded border border-warning px-2 py-1 text-sm">
      <span className="font-medium text-warning">Внимание: незаключен период.</span> {which}:
      книгите още могат да се променят и подаденият файл да не отговаря на тях. Заключете периода в{' '}
      <Link href="/journal" className="underline">
        Статии
      </Link>{' '}
      преди подаване.
    </p>
  );
}

const KIND_LABEL: Record<SaftFileLogRow['kind'], string> = {
  monthly: 'месечен',
  annual: 'годишен',
  ondemand: 'при поискване',
};

/** History of the files (step 9, ADR-0061): who downloaded or checked which file, when. */
function History({ rows }: { rows: SaftFileLogRow[] }) {
  if (rows.length === 0) {
    return <p className="text-sm text-fg-muted">Още няма изтеглени или проверени файлове.</p>;
  }
  const when = new Intl.DateTimeFormat('bg-BG', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Europe/Sofia',
  });
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">История на файловете SAF-T</caption>
        <thead>
          <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
            <th scope="col" className="px-2 py-1 font-normal">
              Кога
            </th>
            <th scope="col" className="px-2 py-1 font-normal">
              Кой
            </th>
            <th scope="col" className="px-2 py-1 font-normal">
              Действие
            </th>
            <th scope="col" className="px-2 py-1 font-normal">
              Файл
            </th>
            <th scope="col" className="px-2 py-1 font-normal">
              Версия
            </th>
            <th scope="col" className="px-2 py-1 font-normal">
              Период
            </th>
            <th scope="col" className="px-2 py-1 font-normal">
              SHA-256
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-line align-top">
              <td className="px-2 py-1 whitespace-nowrap tabular-nums">{when.format(r.at)}</td>
              <td className="px-2 py-1">{r.user}</td>
              <td className="px-2 py-1">
                {r.action === 'download' ? 'изтегляне' : 'проверка'}
                {r.findings !== null ? (
                  <div
                    className={`text-xs ${r.findings === 0 ? 'text-positive' : 'text-negative'}`}
                  >
                    {r.findings === 0
                      ? 'без несъответствия'
                      : `${r.findings} ${r.findings === 1 ? 'несъответствие' : 'несъответствия'}`}
                  </div>
                ) : null}
              </td>
              <td className="px-2 py-1">
                {r.fileName}
                <div className="text-xs text-fg-muted">
                  {KIND_LABEL[r.kind]}, {(r.bytes / 1024).toFixed(1).replace('.', ',')} KB
                </div>
              </td>
              <td className="px-2 py-1">{r.version}</td>
              <td className="px-2 py-1">
                {r.periodLocked ? 'заключен' : <span className="text-warning">незаключен</span>}
              </td>
              <td className="px-2 py-1 font-mono text-xs break-all">{r.sha256}</td>
            </tr>
          ))}
        </tbody>
      </table>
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
  if (!allowed(role, 'accounting.view')) {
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
      const locks = {
        monthly: await saftPeriodLock(c, from, to),
        annual: await saftPeriodLock(c, `${period.year}-01-01`, `${period.year}-12-31`),
        ondemand: await saftPeriodLock(c, odFrom, odTo),
      };
      return { version, profile, eik, regions, countries, readiness, annual, onDemand, locks };
    },
  );

  const { version, profile, eik, regions, countries, readiness, annual, onDemand, locks } = data;
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };

  // "Провери файла": the same snapshot generation as the download, kept in memory only.
  const checkKind =
    query.check === 'monthly' || query.check === 'annual' || query.check === 'ondemand'
      ? query.check
      : null;
  const check = checkKind
    ? await withTenant(
        appPool,
        tenant,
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
  // Every check goes into the history with the hash of the file it checked (ADR-0061).
  if (check?.ok && checkKind) {
    const span =
      checkKind === 'annual'
        ? { from: `${period.year}-01-01`, to: `${period.year}-12-31` }
        : checkKind === 'ondemand'
          ? { from: odFrom, to: odTo }
          : { from, to };
    await withTenant(appPool, tenant, (c) =>
      logSaftFile(c, {
        action: 'check',
        kind: checkKind,
        ...span,
        version: check.version,
        fileName: check.fileName,
        bytes: check.bytes,
        sha256: check.sha256,
        findings: check.schemaFindings + check.ruleFindings,
      }),
    );
  }
  // Read after the check, so that it is already in the list.
  const history = await withTenant(appPool, tenant, (c) => saftFileHistory(c, 50));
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
        <p className="mb-2 text-sm text-fg-muted">
          Месецът и годината са на избрания период: сменят се от бутона за период горе или с{' '}
          <kbd className="rounded border border-line px-1 text-xs">Alt</kbd>+
          <kbd className="rounded border border-line px-1 text-xs">P</kbd>.
        </p>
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
            <LockWarning lock={locks.monthly} />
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
        <LockWarning lock={locks.annual} />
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
        <LockWarning lock={locks.ondemand} />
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

      <section
        aria-labelledby="history-h"
        id="history"
        className="mb-6 rounded border border-line p-3"
      >
        <h2 id="history-h" className="mb-1 font-semibold">
          История на файловете
        </h2>
        <p className="mb-2 text-sm text-fg-muted">
          Всяко изтегляне и всяка проверка: кой и кога, версията на схемата и отпечатъкът SHA-256 на
          файла. По отпечатъка се доказва кой точно файл е подаден. Самите файлове не се пазят.
        </p>
        <History rows={history} />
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
