'use client';
import { useEffect } from 'react';
import { ErrorView } from '@/components/ErrorView';
import { isTheme, themeAttr, THEME_COOKIE } from '@/theme/theme';
import './globals.css';

/** The whole page failed, most often because the database does not answer. */
export default function GlobalError(props: { error: unknown; retry: () => void }) {
  useEffect(() => {
    const theme = document.cookie.match(new RegExp(`(?:^|; )${THEME_COOKIE}=(\\w+)`))?.[1];
    const attr = isTheme(theme) ? themeAttr(theme) : undefined;
    if (attr) document.documentElement.dataset.theme = attr;
  }, []);
  return (
    <html lang="bg">
      <body className="min-h-screen">
        <title>Грешка — Кантора</title>
        <main className="mx-auto mt-24 max-w-xl p-6">
          <ErrorView {...props} />
        </main>
      </body>
    </html>
  );
}
