import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { FailedActionDialog } from '@/components/FailedActionDialog';
import { EARLY_SUBMIT, FormsReady } from '@/components/early-submit';
import { currentSession } from '@/lib/session';
import { storedTheme } from '@/theme/actions';
import { isTheme, themeAttr, THEME_COOKIE, type Theme } from '@/theme/theme';
import { ThemeHotkey } from '@/theme/ThemeHotkey';
import './globals.css';

export const metadata: Metadata = {
  title: 'Кантора',
  description: 'Облачна система за счетоводни кантори',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const cookieTheme = (await cookies()).get(THEME_COOKIE)?.value;
  const theme: Theme = isTheme(cookieTheme) ? cookieTheme : 'system';

  // The theme remembered for the signed-in user wins over this browser's cookie.
  let stored: Theme | null = null;
  const session = await currentSession();
  if (session?.user.twoFactorEnabled) {
    stored = await storedTheme(session.user.id);
  }
  const effective = stored ?? theme;
  // Our own policy for this request (request-guard.ts); a script without its number does not run.
  const policy = (await headers()).get('content-security-policy') ?? '';
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];

  return (
    <html lang="bg" data-theme={themeAttr(effective)}>
      <body className="min-h-screen">
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: EARLY_SUBMIT }} />
        <FormsReady />
        <ThemeHotkey stored={stored} />
        <FailedActionDialog />
        {children}
      </body>
    </html>
  );
}
