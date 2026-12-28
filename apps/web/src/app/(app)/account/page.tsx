import { deviceLabel } from '@kantora/domain';
import { signInEvents, withUser } from '@kantora/db';
import { headers } from 'next/headers';
import { auth } from '@/lib/auth';
import { appPool } from '@/lib/db';
import { requireSession } from '@/lib/session';
import { SignInEvents } from '@/components/SignInEvents';
import { ChangePassword, NewPhone } from './ProtectionForms';
import { SessionList, type SessionRow } from './SessionList';

export default async function AccountPage() {
  const current = await requireSession();
  const sessions = await auth.api.listSessions({ headers: await headers() });
  const events = await withUser(appPool, current.user.id, (c) =>
    signInEvents(c, { userId: current.user.id, limit: 15 }),
  );
  const rows: SessionRow[] = sessions
    .map((s) => ({
      id: s.id,
      device: deviceLabel(s.userAgent),
      ip: s.ipAddress ?? '—',
      createdAt: new Date(s.createdAt).toISOString(),
      current: s.id === current.session.id,
    }))
    .sort(
      (a, b) => Number(b.current) - Number(a.current) || b.createdAt.localeCompare(a.createdAt),
    );

  return (
    <div className="max-w-4xl">
      <h1 className="mb-1 text-xl font-semibold">Профил</h1>
      <p className="mb-6 text-sm text-fg-muted">
        {current.user.name} · {current.user.email} · двуфакторна защита: включена
      </p>
      <h2 className="mb-2 font-semibold">Активни сесии</h2>
      <p className="mb-3 text-sm text-fg-muted">
        Ако не познавате някое устройство, прекратете сесията му и сменете паролата.
      </p>
      <SessionList sessions={rows} />
      <div className="my-6 grid items-start gap-4 md:grid-cols-2">
        <ChangePassword />
        <NewPhone />
      </div>
      <h2 className="mb-2 font-semibold">Последни входове</h2>
      <p className="mb-3 text-sm text-fg-muted">
        Вижда ги и собственикът на кантората, в която работите.
      </p>
      <SignInEvents rows={events.rows} />
    </div>
  );
}
