import { can, isRole } from '@kantora/domain';
import { signInEvents, withTenant } from '@kantora/db';
import Link from '@/components/Link';
import { z } from 'zod';
import { SignInEvents } from '@/components/SignInEvents';
import { Button, EmptyState, inputClass } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';

const Search = z.object({
  user: z.uuid().optional().catch(undefined),
  before: z
    .string()
    .regex(/^\d{1,18}$/)
    .optional()
    .catch(undefined),
});

/** Входове (ADR-0071): who signed in, from where, and the failed tries. Only for the owner. */
export default async function SignInsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !isRole(role) || !can(role, 'audit.view')) {
    return (
      <EmptyState
        title="Входовете на екипа вижда собственикът на кантората"
        next="Своите входове виждате в „Профил“."
      />
    );
  }
  const s = Search.parse(await searchParams);
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id };
  const { page, users } = await withTenant(appPool, tenant, async (c) => ({
    page: await signInEvents(c, {
      ...(s.user ? { userId: s.user } : {}),
      ...(s.before ? { before: s.before } : {}),
    }),
    users: (
      await c.query<{ id: string; full_name: string }>(
        `SELECT u.id, u.full_name FROM app.office_membership m JOIN app.users u ON u.id = m.user_id
         ORDER BY u.full_name`,
      )
    ).rows,
  }));
  const href = (before?: string) => {
    const p = new URLSearchParams({
      ...(s.user ? { user: s.user } : {}),
      ...(before ? { before } : {}),
    });
    return `/audit/sign-ins${p.size ? `?${p.toString()}` : ''}`;
  };

  return (
    <div className="max-w-5xl">
      <h1 className="mb-1 text-xl font-semibold">Входове — {ctx.office.name}</h1>
      <p className="mb-4 text-sm text-fg-muted">
        Входовете и грешните опити на екипа, най-новото отгоре. При съмнителен вход прекратете
        сесиите на човека в{' '}
        <Link className="text-accent underline" href="/team">
          „Екип“
        </Link>
        . Промените по данните са в{' '}
        <Link className="text-accent underline" href="/audit">
          одитния журнал
        </Link>
        .
      </p>
      <form action="/audit/sign-ins" className="mb-4 flex flex-wrap items-end gap-3" role="search">
        <div className="flex flex-col gap-1 text-xs text-fg-muted">
          <label htmlFor="sign-in-user">Потребител</label>
          <select
            id="sign-in-user"
            name="user"
            defaultValue={s.user ?? ''}
            className={`${inputClass} w-56`}
          >
            <option value="">всички</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.full_name}
              </option>
            ))}
          </select>
        </div>
        <Button inline type="submit">
          Покажи
        </Button>
      </form>
      {page.rows.length ? (
        <SignInEvents rows={page.rows} withPerson />
      ) : (
        <EmptyState title="Няма входове за показване" next="Списъкът се пълни сам." />
      )}
      <nav aria-label="Страници" className="mt-3 flex gap-4 text-sm">
        {s.before ? (
          <Link className="text-accent underline" href={href()}>
            ← Най-новите
          </Link>
        ) : null}
        {page.next ? (
          <Link className="text-accent underline" href={href(page.next)}>
            По-стари →
          </Link>
        ) : null}
      </nav>
    </div>
  );
}
