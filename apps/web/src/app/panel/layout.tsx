import type { Metadata } from 'next';
import Link from '@/components/Link';
import type { ReactNode } from 'react';
import { requirePanel } from '@/lib/panel';
import { SignOutLink } from './SignOutLink';

export const metadata: Metadata = { title: 'Кантора: панел за абонаменти' };

export default async function PanelLayout({ children }: { children: ReactNode }) {
  const { user } = await requirePanel();
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center gap-4 border-b border-line-strong bg-surface-raised px-4 py-2">
        <span className="font-semibold">Панел за абонаменти</span>
        <nav aria-label="Панел" className="flex gap-4 text-sm">
          <Link href="/panel" className="text-accent underline">
            Кантори
          </Link>
          <Link href="/panel/log" className="text-accent underline">
            Журнал
          </Link>
        </nav>
        <span className="ml-auto flex items-center gap-3 text-xs text-fg-muted">
          <Link href="/panel/account" className="underline">
            {user.name}
          </Link>
          <SignOutLink />
        </span>
      </header>
      <main className="flex-1 p-6">{children}</main>
    </div>
  );
}
