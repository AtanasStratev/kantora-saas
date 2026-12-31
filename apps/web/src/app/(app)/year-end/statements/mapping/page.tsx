import { can, formatAmount } from '@kantora/domain';
import { fsMappingState, type FsMappingAccount, type FsStatement } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { AccountLines, CopyMappingForm, PrefixMapForm, type LineOption } from '../StatementForms';
import { allowed } from '@/lib/allowed';

/**
 * Съпоставяне сметка → ред на ГФО (ADR-0040). Settings of the company, valid for every
 * year with the same form.
 */
export default async function FsMappingPage({
  searchParams,
}: {
  searchParams: Promise<{ only?: string; set?: string }>;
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
  const wanted = sp.set === 'nas' || sp.set === 'ifrs' ? sp.set : undefined;
  const st = await fsMappingState(appPool, tenant, ctx.period.id, wanted);
  if (!st) {
    return (
      <EmptyState title="Периодът не е намерен" next="Изберете друг период:" shortcut="Alt+P" />
    );
  }
  const canEdit = can(role, 'company.edit');
  const q = (extra: string[]) => {
    const parts = [st.sets.length > 1 ? `set=${st.set}` : '', ...extra].filter(Boolean);
    return parts.length ? `?${parts.join('&')}` : '';
  };
  const only = sp.only === 'unmapped';
  const companyId = ctx.company.id;
  const others = ctx.companies.filter((c) => c.id !== companyId);
  const groups: [FsStatement, string][] = [
    ['balance', 'Балансови сметки'],
    ['income', 'Сметки за приходи и разходи (отбелязани за приключване)'],
  ];

  return (
    <section className="max-w-5xl">
      <p className="mb-2 text-sm">
        <Link href={`/year-end/statements${q([])}`} className="text-accent underline">
          ← Годишен финансов отчет
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">Съпоставяне сметка → ред</h1>
      {st.sets.length > 1 ? (
        <nav className="mb-3 flex gap-4 text-sm" aria-label="Отчети">
          {st.sets.map((x) => (
            <Link
              key={x}
              href={`/year-end/statements/mapping?set=${x}`}
              aria-current={x === st.set ? 'page' : undefined}
              className={x === st.set ? 'font-semibold' : 'text-accent underline'}
            >
              {x === 'ifrs' ? 'ГФО по МСФО' : 'Данни за ГОД към НСИ'}
            </Link>
          ))}
        </nav>
      ) : null}
      <p className="mb-4 max-w-3xl text-sm text-fg-muted">
        На кой ред от баланса или от отчета за приходите и разходите отива всяка сметка.
        Съпоставянето е на фирмата и важи за всяка година със същата форма. Балансовата сметка може
        да има и ред при обратно салдо: например клиент с кредитно салдо отива в „Получени аванси“.
        Салдото се гледа по контрагент. Кои сметки са за приходи и разходи, се отбелязва на екрана{' '}
        <Link href="/year-end" className="text-accent underline">
          Годишно приключване
        </Link>
        .
      </p>
      {!st.templates ? (
        <p className="text-sm" role="note">
          Няма форма на отчета за тази година и рамка.
        </p>
      ) : (
        <>
          {canEdit ? (
            <>
              <PrefixMapForm
                options={st.options as Record<FsStatement, LineOption[]>}
                set={st.set}
              />
              {others.length > 0 ? (
                <CopyMappingForm companies={others.map((c) => ({ id: c.id, name: c.name }))} />
              ) : null}
            </>
          ) : (
            <p className="mb-4 text-sm" role="note">
              Съпоставянето се променя от собственика или главния счетоводител.
            </p>
          )}
          <p className="mb-3 text-sm">
            {only ? (
              <Link href={`/year-end/statements/mapping${q([])}`} className="text-accent underline">
                Покажи всички сметки
              </Link>
            ) : (
              <Link
                href={`/year-end/statements/mapping${q(['only=unmapped'])}`}
                className="text-accent underline"
              >
                Покажи само сметките без ред
              </Link>
            )}
          </p>
          {groups.map(([s, title]) => {
            const accounts = st.accounts.filter(
              (a: FsMappingAccount) => a.statement === s && (!only || !a.line),
            );
            return (
              <section key={s} className="mb-6" aria-labelledby={`map-${s}`}>
                <h2 id={`map-${s}`} className="mb-2 text-lg font-semibold">
                  {title}
                </h2>
                {accounts.length === 0 ? (
                  <p className="text-sm text-fg-muted">Няма сметки.</p>
                ) : (
                  <table className="w-full text-sm" aria-label={title}>
                    <thead>
                      <tr className="border-b border-line text-left text-xs text-fg-muted">
                        <th className="w-64 py-1 pr-3 font-normal">Сметка</th>
                        <th className="w-32 py-1 pr-3 text-right font-normal">
                          Салдо {st.year.year} г. (Дт − Кт)
                        </th>
                        <th className="py-1 font-normal">Ред</th>
                      </tr>
                    </thead>
                    <tbody>
                      {accounts.map((a) => (
                        <tr key={a.id} className="border-b border-line align-top">
                          <td className="py-2 pr-3">
                            {a.code} {a.name}
                          </td>
                          <td className="py-2 pr-3 text-right tabular-nums">
                            {formatAmount(a.balance)}
                          </td>
                          <td className="py-2">
                            <AccountLines
                              set={st.set}
                              statement={s}
                              accountId={a.id}
                              account={`${a.code} ${a.name}`}
                              line={a.line ?? ''}
                              reverse={a.reverse ?? ''}
                              options={st.options[s]}
                              disabled={!canEdit}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            );
          })}
        </>
      )}
    </section>
  );
}
