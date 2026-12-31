import { can, formatAmount, formatDate, type FsRow } from '@kantora/domain';
import { financialStatements, type FsStatement } from '@kantora/db';
import Link from '@/components/Link';
import { ExportLinks } from '@/components/ExportLinks';
import { Button, EmptyState, inputClass } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import {
  CATEGORY_LABEL,
  FORM_LABEL,
  STATEMENT_LABEL,
  nsiCode,
  unitLabel,
} from '@/lib/financial-statements';
import { CategorySelect, FrameworkSelect, PriorImportForm, RemovePrior } from './StatementForms';
import { allowed } from '@/lib/allowed';

/**
 * Годишен финансов отчет по НСС и данни за ГОД на НСИ (ЗСч, чл. 23, 29; СС 1; ADR-0040).
 */
export default async function StatementsPage({
  searchParams,
}: {
  searchParams: Promise<{ form?: string; unit?: string; set?: string }>;
}) {
  const sp = await searchParams;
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
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const form =
    sp.form === 'full' || sp.form === 'small' || sp.form === 'micro' ? sp.form : undefined;
  const unit = sp.unit === 'thousands' ? 'thousands' : 'units';
  const set = sp.set === 'nas' || sp.set === 'ifrs' ? sp.set : undefined;
  const st = await financialStatements(appPool, tenant, ctx.period.id, { form, unit, set });
  if (!st) {
    return (
      <EmptyState title="Периодът не е намерен" next="Изберете друг период:" shortcut="Alt+P" />
    );
  }
  const canEdit = can(role, 'company.edit');
  const y = st.year.year;
  const c = st.checks;
  const problems = c.unmapped.length + c.unequal.length;
  const resultDiffers = c.ledgerResult !== c.statementResult;
  const decimals = unit === 'units' ? 2 : 0;
  const ifrs = st.set === 'ifrs';
  const setQuery = st.sets.length > 1 ? `set=${st.set}` : '';
  const mappingHref = (extra = '') =>
    `/year-end/statements/mapping${[setQuery, extra].filter(Boolean).length ? '?' : ''}${[setQuery, extra].filter(Boolean).join('&')}`;

  return (
    <section className="max-w-5xl">
      <p className="mb-2 text-sm">
        <Link href="/year-end" className="text-accent underline">
          ← Годишно приключване
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">Годишен финансов отчет за {y} г.</h1>
      <p className="mb-4 max-w-3xl text-sm text-fg-muted">
        {ifrs
          ? 'Отчет за финансовото състояние и отчет за печалбата или загубата по МСФО (МСС 1).'
          : 'Баланс и отчет за приходите и разходите по НСС, с кодовете на редовете на годишния отчет за дейността (ГОД) към НСИ.'}{' '}
        В {st.currency === 'EUR' ? 'евро' : 'лева'} (ЗСч, чл. 23). Друга година: <kbd>Alt</kbd>+
        <kbd>P</kbd>.
      </p>
      {st.sets.length > 1 ? (
        <nav className="mb-4 flex gap-4 text-sm" aria-label="Отчети">
          {st.sets.map((s) => (
            <Link
              key={s}
              href={`/year-end/statements?set=${s}`}
              aria-current={s === st.set ? 'page' : undefined}
              className={s === st.set ? 'font-semibold' : 'text-accent underline'}
            >
              {s === 'ifrs' ? 'ГФО по МСФО' : 'Данни за ГОД към НСИ'}
            </Link>
          ))}
        </nav>
      ) : null}

      <div className="mb-4 max-w-xs">
        <FrameworkSelect value={st.framework} disabled={!canEdit} />
      </div>
      {!st.templates ? (
        <p className="mb-4 max-w-3xl text-sm" role="note">
          {ifrs
            ? `От ${y} г. МСС 1 се заменя с МСФО 18 (Регламент (ЕС) 2026/338, за годините от 01.01.2027 г.). Формата по МСФО 18 още не е в системата. Данните за ГОД към НСИ са в съседния раздел.`
            : 'Няма форма на отчета за тази година.'}
        </p>
      ) : (
        <>
          {st.templates.balance.reviewNote ? (
            <p className="mb-3 max-w-3xl rounded border border-negative p-3 text-sm" role="note">
              {st.templates.balance.reviewNote}
            </p>
          ) : null}
          {!ifrs && st.templates.balance.formYear !== y ? (
            <p className="mb-3 max-w-3xl text-sm" role="note">
              Редовете са по формата на НСИ за {st.templates.balance.formYear} г. Формулярите за {y}{' '}
              г. още не са публикувани. Когато излязат, ще бъдат добавени като нова форма.
            </p>
          ) : null}

          <div className="mb-4 flex flex-wrap items-end gap-4">
            {ifrs ? null : (
              <CategorySelect
                value={st.sizeCategory ?? ''}
                options={Object.entries(CATEGORY_LABEL)}
                disabled={!canEdit}
              />
            )}
            <form
              key={`${st.form}-${unit}`}
              method="get"
              className="flex flex-wrap items-end gap-3"
              aria-label="Изглед"
            >
              {setQuery ? <input type="hidden" name="set" value={st.set} /> : null}
              <div className={`flex flex-col gap-1 ${ifrs ? 'hidden' : ''}`}>
                <label htmlFor="fs-form" className="text-xs text-fg-muted">
                  Форма
                </label>
                <select id="fs-form" name="form" className={inputClass} defaultValue={st.form}>
                  {Object.entries(FORM_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="fs-unit" className="text-xs text-fg-muted">
                  Суми
                </label>
                <select id="fs-unit" name="unit" className={inputClass} defaultValue={unit}>
                  <option value="units">в {unitLabel('units', st.currency)}</option>
                  <option value="thousands">в {unitLabel('thousands', st.currency)}</option>
                </select>
              </div>
              <Button inline variant="secondary" type="submit">
                Покажи
              </Button>
            </form>
            <Link href={mappingHref()} className="text-sm text-accent underline">
              Съпоставяне сметка → ред
            </Link>
          </div>

          <div
            className={`mb-4 rounded border p-4 text-sm ${problems > 0 ? 'border-negative' : 'border-line'}`}
            role={problems > 0 ? 'alert' : 'status'}
          >
            <h2 className="mb-1 font-semibold">Проверки</h2>
            {c.unmapped.length > 0 ? (
              <>
                <p className="text-negative">
                  Сметки със салдо без ред ({c.unmapped.length}). Отчетът не е готов, докато не са
                  на ред:{' '}
                  <Link href={mappingHref('only=unmapped')} className="underline">
                    съпоставете ги
                  </Link>
                  .
                </p>
                <ul className="mt-1 ml-5 list-disc">
                  {c.unmapped.map((u) => (
                    <li key={`${u.accountId}-${u.column}`}>
                      {u.code} {u.name}: {formatAmount(u.balance)} (
                      {u.statement === 'balance' ? 'баланс' : 'приходи и разходи'},{' '}
                      {u.column === 'current' ? `${y} г.` : `${y - 1} г.`})
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>Всички сметки със салдо са на ред.</p>
            )}
            {c.unequal.map((u) => (
              <p key={`${u.statement}-${u.column}-${u.left}`} className="text-negative">
                {u.statement === 'balance' ? 'Активът и пасивът' : 'Двете страни на ОПР'} се
                различават с {formatAmount(u.difference, decimals)} (
                {u.column === 'current' ? `${y} г.` : `${y - 1} г.`}
                {unit === 'thousands'
                  ? '; разлика от закръгляването до хиляди, начинът на изравняване не е описан в указанията'
                  : ''}
                ).
              </p>
            ))}
            {c.unequal.length === 0 && c.unmapped.length === 0 ? (
              <p>
                Активът е равен на пасива; печалбата в отчета за резултата е същата като в баланса.
              </p>
            ) : null}
            {resultDiffers ? (
              <p className="text-negative">
                Резултатът по сметките е {formatAmount(c.ledgerResult)}, а в ОПР е{' '}
                {formatAmount(c.statementResult)}.
              </p>
            ) : null}
            {c.drafts > 0 ? (
              <p>Черновите ({c.drafts}) не са в отчета: само осчетоводените статии.</p>
            ) : null}
            {st.previous?.filed ? (
              <p>
                {st.previous.year} г. е от подадения ГФО (файл „{st.previous.filed.fileName}“,
                внесен на {formatDate(st.previous.filed.createdAt)}, в{' '}
                {unitLabel(st.previous.filed.unit, st.previous.year <= 2025 ? 'BGN' : 'EUR')}), не
                от статиите в системата.
                {st.previous.filed.ledgerToo ? (
                  <span className="text-negative">
                    {' '}
                    В системата има и осчетоводени статии за {st.previous.year} г.: ако те са пълни,
                    махнете внесените данни.
                  </span>
                ) : null}
              </p>
            ) : null}
            {st.previous?.converted ? (
              <p className="text-fg-muted">
                {st.previous.year} г. е превалутирана от лева в евро ред по ред, по курса 1,95583 и
                правилата на ЗВЕРБ, чл. 12–13.
              </p>
            ) : null}
            <p className="text-fg-muted">
              Статията за приключване на годината не влиза в отчета: той е еднакъв преди и след
              приключването.
              {st.form !== 'full'
                ? ' Съкратената форма е по СС 1, т. 16.24–16.25 и 20.4–20.5; съставът на „Други приходи“ и „Други разходи“ да се провери от счетоводител.'
                : ''}
            </p>
          </div>

          {(['balance', 'income'] as FsStatement[]).map((s) => (
            <StatementTable
              key={s}
              statement={s}
              title={st.templates?.[s].name ?? STATEMENT_LABEL[s]}
              showCode={!ifrs}
              rows={st[s]}
              year={y}
              previous={st.previous?.year ?? null}
              decimals={decimals}
              params={{ statement: s, form: st.form, unit, ...(setQuery ? { set: st.set } : {}) }}
            />
          ))}
          <section
            className="mb-6 rounded border border-line p-4 text-sm"
            aria-labelledby="fs-prior"
          >
            <h2 id="fs-prior" className="mb-1 font-semibold">
              Сравнителни данни: подаденият ГФО за {y - 1} г.
            </h2>
            <p className="mb-3 max-w-3xl text-fg-muted">
              За фирма, нова в системата: сумите от подадения отчет за {y - 1} г. стават колоната „
              {y - 1} г.“.{' '}
              {y - 1 <= 2025 && st.currency === 'EUR'
                ? 'Внасят се в лева и се превалутират ред по ред (ЗВЕРБ, чл. 12–13). '
                : ''}
              Свалете образеца, попълнете сумите на статиите и го качете.
            </p>
            <p className="mb-3">
              <a
                href={`/export/financial-statements?format=xlsx&template=prior&unit=units${setQuery ? `&set=${st.set}` : ''}`}
                className="text-accent underline"
              >
                Образец за {y - 1} г. (Excel)
              </a>
            </p>
            {canEdit ? <PriorImportForm set={st.set} year={y - 1} /> : null}
            {canEdit && st.previous?.source === 'filed' ? (
              <RemovePrior set={st.set} year={y - 1} />
            ) : null}
          </section>

          <p className="text-sm text-fg-muted">
            Източник на формите: {st.templates.balance.source}; {st.templates.income.source}.
          </p>
        </>
      )}
    </section>
  );
}

const INDENT = ['pl-0', 'pl-5', 'pl-10', 'pl-14', 'pl-20', 'pl-24'];

function StatementTable({
  statement,
  title,
  showCode,
  rows,
  year,
  previous,
  decimals,
  params,
}: {
  statement: FsStatement;
  title: string;
  showCode: boolean;
  rows: FsRow[];
  year: number;
  previous: number | null;
  decimals: number;
  params: Record<string, string>;
}) {
  const id = `fs-${statement}`;
  return (
    <section className="mb-8" aria-labelledby={id}>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <h2 id={id} className="text-lg font-semibold">
          {title}
        </h2>
        <span className="ml-auto">
          <ExportLinks report="financial-statements" params={params} />
        </span>
      </div>
      <table className="w-full text-sm" aria-label={title}>
        <thead>
          <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
            <th className="py-1 pr-3 font-normal">
              {showCode ? 'Раздели, групи, статии' : 'Статии'}
            </th>
            {showCode ? <th className="py-1 pr-3 font-normal">Код на реда</th> : null}
            <th className="py-1 pr-3 text-right font-normal">{year} г.</th>
            {previous ? <th className="py-1 text-right font-normal">{previous} г.</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const strong = r.kind !== 'item';
            return (
              <tr key={r.code} className={`border-b border-line ${strong ? 'font-semibold' : ''}`}>
                <td className={`py-1 pr-3 ${INDENT[r.level] ?? 'pl-24'}`}>{r.label}</td>
                {showCode ? (
                  <td className="py-1 pr-3 text-fg-muted tabular-nums">{nsiCode(r.code)}</td>
                ) : null}
                <td className="py-1 pr-3 text-right tabular-nums">
                  {r.kind === 'heading' ? '' : formatAmount(r.current, decimals)}
                </td>
                {previous ? (
                  <td className="py-1 text-right tabular-nums">
                    {r.kind === 'heading' || r.previous === null
                      ? ''
                      : formatAmount(r.previous, decimals)}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
