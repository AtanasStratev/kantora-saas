import {
  SAFT_NOMENCLATURE_KINDS,
  formatDate,
  isSaftNomenclatureKind,
  type SaftNomenclatureKind,
} from '@kantora/domain';
import { saftNomenclatureItems, saftNomenclatureSets, withTenant } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState, inputClass } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';

const PAGE = 100;

/** Column titles for the extra attributes of a kind; others are not shown. */
const ATTR_COLUMNS: Partial<Record<SaftNomenclatureKind, { key: string; label: string }[]>> = {
  tax: [
    { key: 'taxType', label: 'Вид' },
    { key: 'rate', label: 'Ставка (както в източника)' },
  ],
  payment_mechanism: [{ key: 'paymentMethod', label: 'Начин на плащане' }],
  currency: [
    { key: 'numeric', label: 'Цифров код' },
    { key: 'minorUnits', label: 'Знаци след запетаята' },
  ],
  iban_format: [
    { key: 'length', label: 'Знаци' },
    { key: 'format', label: 'Формат' },
  ],
};

export default async function SaftNomenclaturesPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; q?: string; page?: string }>;
}) {
  const ctx = await getAppContext();
  if (!ctx.office) return null;
  const sp = await searchParams;
  const kind: SaftNomenclatureKind =
    sp.kind && isSaftNomenclatureKind(sp.kind) ? sp.kind : 'account';
  const q = (sp.q ?? '').trim().slice(0, 100);
  const page = Math.max(1, Number.parseInt(sp.page ?? '1', 10) || 1);

  const { sets, result } = await withTenant(
    appPool,
    { userId: ctx.user.id, officeId: ctx.office.id },
    async (c) => {
      const sets = await saftNomenclatureSets(c);
      const current = sets[0];
      const result = current
        ? await saftNomenclatureItems(c, current.version, kind, {
            search: q,
            limit: PAGE,
            offset: (page - 1) * PAGE,
          })
        : null;
      return { sets, result };
    },
  );
  const set = sets[0];
  const meta = SAFT_NOMENCLATURE_KINDS.find((k) => k.kind === kind) ?? SAFT_NOMENCLATURE_KINDS[0];
  const attrCols = ATTR_COLUMNS[kind] ?? [];
  const showEn = kind === 'uom';
  const showGroup = kind === 'account' || kind === 'tax' || kind === 'cn8';
  const href = (p: { kind?: string; q?: string; page?: number }) => {
    const u = new URLSearchParams();
    u.set('kind', p.kind ?? kind);
    if ((p.q ?? q) !== '') u.set('q', p.q ?? q);
    if (p.page && p.page > 1) u.set('page', String(p.page));
    return `/parameters/saft?${u.toString()}`;
  };
  const pages = result ? Math.max(1, Math.ceil(result.total / PAGE)) : 1;

  return (
    <div>
      <p className="mb-1 text-sm">
        <Link href="/parameters" className="text-accent underline">
          Параметри по закон
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">Номенклатури на НАП за SAF-T</h1>
      {!set || !result ? (
        <EmptyState
          title="Номенклатурите не са заредени"
          next="Те идват с обновяване на програмата от официалния файл на НАП."
        />
      ) : (
        <>
          <p className="mb-4 max-w-3xl text-sm text-fg-muted">
            Версия {set.version}, в сила от {formatDate(set.validFrom)}
            {set.validTo ? ` до ${formatDate(set.validTo)}` : ''}. Източник:{' '}
            <a
              href={set.sourceUrl}
              className="text-accent underline"
              rel="noreferrer noopener"
              target="_blank"
            >
              {set.sourceRef}
            </a>
            . Данните са заредени без промяна от официалния файл и не се редактират. Проверени на{' '}
            {formatDate(set.verifiedAt)}.
          </p>

          <nav aria-label="Номенклатури" className="mb-3 flex flex-wrap gap-2 text-sm">
            {SAFT_NOMENCLATURE_KINDS.map((k) => (
              <Link
                key={k.kind}
                href={href({ kind: k.kind, q: '' })}
                aria-current={k.kind === kind ? 'page' : undefined}
                className={`rounded border px-2 py-0.5 ${k.kind === kind ? 'border-accent font-semibold' : 'border-line'}`}
              >
                {k.label}{' '}
                <span className="text-xs text-fg-muted tabular-nums">
                  {set.counts[k.kind] ?? 0}
                </span>
              </Link>
            ))}
          </nav>

          <form method="get" className="mb-3 flex flex-wrap items-end gap-3">
            <input type="hidden" name="kind" value={kind} />
            <label className="flex flex-col gap-1 text-xs text-fg-muted">
              Търсене по код или наименование
              <input
                name="q"
                type="search"
                defaultValue={q}
                maxLength={100}
                className={`${inputClass} w-72`}
              />
            </label>
            <button
              type="submit"
              className="rounded bg-accent px-3 py-1.5 font-medium text-accent-fg"
            >
              Търси
            </button>
            <span className="text-xs text-fg-muted">
              Лист „{meta.sheet}“, поле {meta.field}
            </span>
          </form>

          <p className="mb-2 text-sm" role="status">
            {result.total === 0
              ? 'Няма намерени записи.'
              : `${result.total} записа${pages > 1 ? `, страница ${page} от ${pages}` : ''}`}
          </p>

          {result.total > 0 ? (
            <table className="w-full border-collapse text-sm" aria-label={meta.label}>
              <thead>
                <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                  <th className="w-28 px-2 py-1 font-normal">Код</th>
                  <th className="px-2 py-1 font-normal">Наименование</th>
                  {showEn ? <th className="px-2 py-1 font-normal">На английски</th> : null}
                  {attrCols.map((a) => (
                    <th key={a.key} className="px-2 py-1 font-normal">
                      {a.label}
                    </th>
                  ))}
                  {showGroup ? <th className="px-2 py-1 font-normal">Група</th> : null}
                </tr>
              </thead>
              <tbody>
                {result.items.map((i) => (
                  <tr key={i.code} className="border-b border-line align-top">
                    <td className="px-2 py-1 tabular-nums">{i.code}</td>
                    <td className="px-2 py-1">{i.name}</td>
                    {showEn ? <td className="px-2 py-1 text-fg-muted">{i.nameEn}</td> : null}
                    {attrCols.map((a) => (
                      <td key={a.key} className="px-2 py-1 tabular-nums">
                        {(i.attrs?.[a.key] ?? '').replace(/^(-?\d+)\.(\d+)$/, '$1,$2')}
                      </td>
                    ))}
                    {showGroup ? <td className="px-2 py-1 text-fg-muted">{i.groupName}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}

          {pages > 1 ? (
            <nav aria-label="Страници" className="mt-3 flex gap-3 text-sm">
              {page > 1 ? (
                <Link href={href({ page: page - 1 })} className="text-accent underline">
                  Предишна
                </Link>
              ) : null}
              {page < pages ? (
                <Link href={href({ page: page + 1 })} className="text-accent underline">
                  Следваща
                </Link>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}
