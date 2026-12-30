import { Card } from '@/components/ui';
import { LegalLinks } from '@/legal/LegalPage';
import { env } from '@/lib/env';
import { safeNext } from '@/lib/safe-next';
import { LoginForm } from './LoginForm';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  return (
    <Card title="Вход">
      <LoginForm next={safeNext(next)} />
      {/* The address of the panel serves only the panel and the sign-in. */}
      <LegalLinks site={env.PUBLIC_URL} />
    </Card>
  );
}
