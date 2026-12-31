import { can, SAFT_ACCOUNT_TYPE_LABEL } from '@kantora/domain';
import { saftMapping, saftReadinessFor, saftVersionOn, withTenant } from '@kantora/db';
import Link from '@/components/Link';
import { Badge, EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { FillSuggestionsButton, SaftAccountForm } from './forms';
import { allowed } from '@/lib/allowed';

const pad = (n: number) => String(n).padStart(2, '0');

export default async function SaftMappingPage() {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return (
      <EmptyState
        title="Изберете фирма"
        next="Съпоставянето е отделно за всяка фирма:"
        shortcut="Ctrl+Shift+K"
      />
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
  const canEdit = can(role, 'company.edit');
  const period = ctx.period;
  const from = period ? `${period.year}-${pad(period.month)}-01` : null;
  const to = period
    ? `${period.year}-${pad(period.month)}-${pad(new Date(Date.UTC(period.year, period.month, 0)).getUTCDate())}`
    : null;

  const data = await withTenant(
    appPool,
    { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id },
    async (c) => {
      const today = new Date().toISOString().slice(0, 10);
      const latest = await c.query<{ version: string }>(
        'SELECT version FROM app.saft_nomenclature_set ORDER BY valid_from DESC LIMIT 1',
      );
      const version = (await saftVersionOn(c, to ?? today)) ?? latest.rows[0]?.version ?? null;
      if (!version) return null;
      const mapping = await saftMapping(c, version);
      const readiness = from && to ? await saftReadinessFor(c, from, to) : null;
      return { version, mapping, readiness };
    },
  );

  if (!data) {
    return (
      <EmptyState
        title="Номенклатурите на НАП не са заредени"
        next="Те идват с обновяване на програмата."
      />
    );
  }
  const { version, mapping, readiness } = data;
  const nraName = new Map(mapping.nra.map((n) => [n.code, n.name]));
  const fillable = mapping.rows.filter((r) => !r.saftCode && r.suggestion.kind === 'match').length;
  const mapped = mapping.rows.filter((r) => r.saftCode && r.saftType).length;
  const errors = readiness?.issues.filter((i) => i.severity === 'error') ?? [];
  const warnings = readiness?.issues.filter((i) => i.severity === 'warning') ?? [];

  return (
    <div>
      <p className="mb-1 text-sm">
        <Link href="/accounts" className="text-accent underline">
          Сметкоплан
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">Съпоставяне със SAF-T — {ctx.company.name}</h1>
      <p className="mb-4 max-w-3xl text-sm text-fg-muted">
        Всяка сметка от сметкоплана се подава в SAF-T с код от{' '}
        <Link href="/parameters/saft?kind=account" className="text-accent underline">
          номенклатурата на сметките на НАП
        </Link>{' '}
        (версия {version}) и с вид: активна, пасивна или активно-пасивна. Програмата предлага код по
        началото на номера на сметката, а вида по раздела на номенклатурата. Предложението не се
        записва, докато не го потвърдите. Ставките по ДДС се свързват с кодовете на НАП автоматично.
      </p>

      {readiness && period ? (
        <section aria-labelledby="readiness" className="mb-6 rounded border border-line p-3">
          <h2 id="readiness" className="mb-2 font-semibold">
            Готовност за SAF-T за {pad(period.month)}.{period.year}
          </h2>
          {readiness.issues.length === 0 ? (
            <p className="text-sm text-positive">Няма какво да липсва за този период.</p>
          ) : (
            <>
              <p className="mb-2 text-sm">
                {errors.length} {errors.length === 1 ? 'пречка' : 'пречки'} за генериране,{' '}
                {warnings.length} {warnings.length === 1 ? 'предупреждение' : 'предупреждения'}.
              </p>
              <ul className="max-h-64 overflow-auto text-sm">
                {[...errors, ...warnings].map((i, n) => (
                  <li key={n} className="flex gap-2 border-t border-line py-1">
                    <span className={i.severity === 'error' ? 'text-negative' : 'text-warning'}>
                      {i.severity === 'error' ? 'Пречка' : 'Внимание'}
                    </span>
                    {i.href && i.href !== '/accounts/saft' ? (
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
          )}
        </section>
      ) : null}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm" role="status">
          Съпоставени {mapped} от {mapping.rows.length} сметки.
        </p>
        {canEdit ? <FillSuggestionsButton version={version} count={fillable} /> : null}
      </div>

      {mapping.rows.length === 0 ? (
        <EmptyState title="Сметкопланът е празен" next="Първо добавете сметки в „Сметкоплан“." />
      ) : (
        <>
          <datalist id="nra-accounts">
            {mapping.nra.map((n) => (
              <option key={n.code} value={n.code}>
                {n.name}
              </option>
            ))}
          </datalist>
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="w-24 px-2 py-1 font-normal">Сметка</th>
                <th className="px-2 py-1 font-normal">Наименование</th>
                <th className="px-2 py-1 font-normal">Код и вид по SAF-T</th>
                <th className="px-2 py-1 font-normal">По номенклатурата на НАП</th>
              </tr>
            </thead>
            <tbody>
              {mapping.rows.map((r) => {
                const suggestedCode = r.suggestion.kind === 'match' ? r.suggestion.code : null;
                const shownCode = r.saftCode ?? suggestedCode;
                const done = Boolean(r.saftCode && r.saftType);
                return (
                  <tr key={r.id} className="border-b border-line align-top">
                    <td className={`px-2 py-1 tabular-nums ${r.isPostable ? '' : 'font-semibold'}`}>
                      {r.code}
                    </td>
                    <td className="px-2 py-1">
                      {r.name}
                      <div className="text-xs text-fg-muted">
                        {r.isPostable ? 'за осчетоводяване' : 'групова'}
                        {r.isActive ? '' : ' · неактивна'}
                      </div>
                    </td>
                    <td className="px-2 py-1">
                      {canEdit ? (
                        <SaftAccountForm
                          accountId={r.id}
                          accountCode={r.code}
                          code={r.saftCode}
                          type={r.saftType}
                          suggestedCode={suggestedCode}
                          suggestedType={r.suggestedType}
                        />
                      ) : (
                        <span className="tabular-nums">
                          {r.saftCode ?? '—'}
                          {r.saftType ? ` · ${SAFT_ACCOUNT_TYPE_LABEL[r.saftType]}` : ''}
                        </span>
                      )}
                      <div className="mt-1">
                        {done ? (
                          <Badge kind="posted">записано</Badge>
                        ) : r.saftCode || r.saftType ? (
                          <Badge kind="warning">непълно</Badge>
                        ) : suggestedCode ? (
                          <Badge kind="warning">предложение, не е записано</Badge>
                        ) : r.suggestion.kind === 'choose' ? (
                          <Badge kind="warning">
                            изберете: {r.suggestion.options.slice(0, 6).join(', ')}
                            {r.suggestion.options.length > 6 ? '…' : ''}
                          </Badge>
                        ) : (
                          <Badge kind="warning">няма предложение</Badge>
                        )}
                      </div>
                    </td>
                    <td className="px-2 py-1 text-fg-muted">
                      {shownCode ? (nraName.get(shownCode) ?? 'няма такъв код') : ''}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
