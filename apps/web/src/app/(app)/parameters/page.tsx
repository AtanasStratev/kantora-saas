import { formatDate, parameterLabel, yearCoverage, type YearCoverage } from '@kantora/domain';
import { withTenant } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';

const comma = (v: string) => v.replace('.', ',');
const SPLIT_LABEL: Record<string, string> = {
  pensionBornBefore1960: 'Пенсии, родени преди 1960 г.',
  pensionBornAfter1959: 'Пенсии, родени след 1959 г.',
  illnessMaternity: 'Общо заболяване и майчинство',
  unemployment: 'Безработица',
  universalPensionFund: 'Универсален пенсионен фонд',
};

type SplitV = { employer: string; employee: string };
const isSplit = (v: unknown): v is SplitV =>
  typeof v === 'object' && v !== null && 'employer' in v && 'employee' in v;

/** A readable view of a structured value; long tables are folded. */
function JsonValue({ value }: { value: unknown }) {
  if (isSplit(value)) {
    return (
      <span>
        работодател {comma(value.employer)} · служител {comma(value.employee)}
      </span>
    );
  }
  if (typeof value !== 'object' || value === null) return <span>{JSON.stringify(value)}</span>;
  const v = value as Record<string, unknown>;
  if (Object.values(v).every(isSplit)) {
    return (
      <ul className="text-left">
        {Object.entries(v).map(([k, s]) => (
          <li key={k}>
            {SPLIT_LABEL[k] ?? k}: работодател {comma((s as SplitV).employer)} · служител{' '}
            {comma((s as SplitV).employee)}
          </li>
        ))}
      </ul>
    );
  }
  if (Array.isArray(v.days)) {
    const days = v.days as { date: string; name: string }[];
    return (
      <details className="text-left">
        <summary className="cursor-pointer">{days.length} дни</summary>
        <ul>
          {days.map((d) => (
            <li key={d.date}>
              {formatDate(d.date)} {d.name}
            </li>
          ))}
        </ul>
      </details>
    );
  }
  if (Array.isArray(v.rows) && Array.isArray(v.groups)) {
    const rows = v.rows as { n: number; label: string; amounts: (string | null)[] }[];
    const groups = v.groups as string[];
    return (
      <details className="text-left">
        <summary className="cursor-pointer">
          {rows.length} дейности × {groups.length} групи професии
        </summary>
        <table className="mt-1 text-xs">
          <thead>
            <tr>
              <th className="px-1 font-normal">№</th>
              <th className="px-1 font-normal">Дейност</th>
              {groups.map((g, i) => (
                <th key={g} className="px-1 font-normal" title={g}>
                  {i + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.n} className="border-t border-line align-top">
                <td className="px-1">{r.n}</td>
                <td className="px-1">{r.label}</td>
                {r.amounts.map((a, i) => (
                  <td key={i} className="px-1 text-right tabular-nums">
                    {a ? comma(a) : '–'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    );
  }
  if (Array.isArray(v.rows)) {
    const rows = v.rows as { kid: string; name: string; rate: string }[];
    return (
      <details className="text-left">
        <summary className="cursor-pointer">{rows.length} икономически дейности</summary>
        <table className="mt-1 text-xs">
          <tbody>
            {rows.map((r) => (
              <tr key={r.kid} className="border-t border-line align-top">
                <td className="px-1">{r.kid}</td>
                <td className="px-1">{r.name}</td>
                <td className="px-1 text-right tabular-nums">{comma(r.rate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    );
  }
  return <span>{JSON.stringify(value)}</span>;
}

type Row = {
  key: string;
  value_numeric: string | null;
  value_json: unknown;
  valid_from: string;
  valid_to: string | null;
  source_url: string;
  source_ref: string;
  verified_at: string;
};

/** One line per year: whether the program can work with it, and what it still waits for. */
function YearStatus({ coverage }: { coverage: YearCoverage }) {
  const { year, missing, ending } = coverage;
  return (
    <li>
      <strong>{year} г.:</strong>{' '}
      {missing.length === 0 ? (
        'всички стойности, които законът определя за годината, са въведени.'
      ) : (
        <>
          още липсват {missing.length}. Заплати за {year} г. не се изчисляват, докато текстовете не
          бъдат обнародвани и въведени.
          <ul className="ml-5 list-disc text-fg-muted">
            {missing.map((k) => (
              <li key={k}>{parameterLabel(k)}</li>
            ))}
          </ul>
        </>
      )}
      {ending.length > 0 && (
        <ul className="ml-5 list-disc text-fg-muted">
          {ending.map((e) => (
            <li key={e.key}>
              Важи само до {formatDate(e.on)}: {parameterLabel(e.key)}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export default async function ParametersPage() {
  const ctx = await getAppContext();
  if (!ctx.office) return null;
  const rows = await withTenant(
    appPool,
    { userId: ctx.user.id, officeId: ctx.office.id },
    async (c) => {
      const r = await c.query<Row>(
        `SELECT key, value_numeric::text, value_json, to_char(valid_from, 'YYYY-MM-DD') AS valid_from,
              to_char(valid_to, 'YYYY-MM-DD') AS valid_to, source_url, source_ref,
              to_char(verified_at, 'YYYY-MM-DD') AS verified_at
       FROM app.legal_parameter ORDER BY key, valid_from DESC`,
      );
      return r.rows;
    },
  );

  const thisYear = Number(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia', year: 'numeric' }).format(
      new Date(),
    ),
  );
  const versions = rows.map((r) => ({
    key: r.key,
    validFrom: r.valid_from,
    validTo: r.valid_to,
    verifiedAt: r.verified_at,
  }));

  return (
    <div>
      <h1 className="mb-1 text-xl font-semibold">Параметри по закон</h1>
      <p className="mb-4 max-w-3xl text-sm text-fg-muted">
        Ставки, прагове и курсове с дата на действие и официален източник. Системата не пресмята
        нищо със стойност без източник. Промени се правят само от поддръжката след проверка в
        официалния текст.
      </p>
      <section aria-labelledby="years" className="mb-4 max-w-3xl text-sm">
        <h2 id="years" className="mb-1 font-semibold">
          Готовност по години
        </h2>
        <ul className="space-y-1">
          {[thisYear, thisYear + 1].map((y) => (
            <YearStatus key={y} coverage={yearCoverage(versions, y)} />
          ))}
        </ul>
      </section>
      <p className="mb-4 text-sm">
        <Link href="/parameters/saft" className="text-accent underline">
          Номенклатури на НАП за SAF-T
        </Link>{' '}
        <span className="text-fg-muted">
          (сметки, данъчни кодове, мерни единици, видове документи и др.)
        </span>
      </p>
      {rows.length === 0 ? (
        <EmptyState
          title="Още няма въведени параметри"
          next="Те се добавят заедно с модулите, които ги ползват."
        />
      ) : (
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className="px-2 py-1 font-normal">Параметър</th>
              <th className="px-2 py-1 text-right font-normal">Стойност</th>
              <th className="px-2 py-1 font-normal">Валиден</th>
              <th className="px-2 py-1 font-normal">Източник</th>
              <th className="px-2 py-1 font-normal">Проверен</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.key}-${r.valid_from}`} className="border-b border-line align-top">
                <td className="px-2 py-1">
                  {parameterLabel(r.key)}
                  <div className="text-xs text-fg-muted">{r.key}</div>
                </td>
                <td className="px-2 py-1 text-right tabular-nums">
                  {r.value_numeric !== null ? (
                    r.value_numeric.replace(/0+$/, '').replace(/\.$/, '').replace('.', ',')
                  ) : (
                    <JsonValue value={r.value_json} />
                  )}
                </td>
                <td className="px-2 py-1 whitespace-nowrap">
                  от {formatDate(r.valid_from)}
                  {r.valid_to ? ` до ${formatDate(r.valid_to)}` : ''}
                </td>
                <td className="px-2 py-1">
                  <a
                    href={r.source_url}
                    className="text-accent underline"
                    rel="noreferrer noopener"
                    target="_blank"
                  >
                    {r.source_ref}
                  </a>
                </td>
                <td className="px-2 py-1 whitespace-nowrap">{formatDate(r.verified_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
