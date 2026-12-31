import 'server-only';
import { stockMovementType, type Role } from '@kantora/domain';
import Link from '@/components/Link';
import type { ReactNode } from 'react';
import { EmptyState } from '@/components/ui';
import { getAppContext, type AppContext, type PeriodRef } from '@/lib/context';
import { allowed } from '@/lib/allowed';

const pad = (n: number) => String(n).padStart(2, '0');

export function monthRange(p: { year: number; month: number }): { from: string; to: string } {
  const last = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
  return {
    from: `${p.year}-${pad(p.month)}-01`,
    to: `${p.year}-${pad(p.month)}-${pad(last)}`,
  };
}

export type StockScope = {
  ctx: AppContext;
  role: Role;
  tenant: { userId: string; officeId: string; companyId: string };
  period: PeriodRef | null;
};

/** The company, the role and the period, or the screen that says what is missing. */
export async function stockScope(): Promise<StockScope | { screen: ReactNode }> {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return {
      screen: (
        <EmptyState
          title="Изберете фирма"
          next="Складът е отделен за всяка фирма:"
          shortcut="Ctrl+Shift+K"
        />
      ),
    };
  }
  if (!allowed(role, 'accounting.view')) {
    return {
      screen: (
        <EmptyState
          title="Нямате достъп до счетоводството"
          next="Обърнете се към собственика на кантората."
        />
      ),
    };
  }
  return {
    ctx,
    role,
    tenant: { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id },
    period: ctx.period,
  };
}

const TABS = [
  { href: '/stock', label: 'Движения' },
  { href: '/stock/balances', label: 'Наличности и равняване' },
  { href: '/stock/items', label: 'Артикули и складове' },
  { href: '/stock/import', label: 'Внос от Excel' },
] as const;

export function StockTabs({ current }: { current: (typeof TABS)[number]['href'] }) {
  return (
    <nav aria-label="Склад" className="mb-4 flex flex-wrap gap-2 text-sm">
      {TABS.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={t.href === current ? 'page' : undefined}
          className={`rounded border px-2 py-0.5 ${t.href === current ? 'border-accent font-semibold' : 'border-line'}`}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/** Quantity for display: decimal comma, grouped thousands, no trailing zeros. */
export function qty(v: string): string {
  const [i = '0', f = ''] = v.split('.');
  const frac = f.replace(/0+$/, '');
  const int = i.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
  return frac ? `${int},${frac}` : int;
}

export const typeLabel = (t: string) =>
  t === 'opening' ? 'Начална наличност' : (stockMovementType(t)?.label ?? t);
