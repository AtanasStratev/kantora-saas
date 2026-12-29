'use client';
import Link from '@/components/Link';
import { useEffect, useRef } from 'react';
import { Button } from './ui';

/** What the user sees when a page fails: what to do next and a code that is in our log. */
export function ErrorView({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = (error as { digest?: unknown } | null)?.digest;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="max-w-xl">
      <h1 ref={heading} tabIndex={-1} className="mb-2 text-xl font-semibold">
        Страницата не можа да се отвори
      </h1>
      <p className="mb-2 text-sm">
        Грешката е при нас. Ако сте записвали нещо, проверете дали е записано, преди да го въведете
        отново.
      </p>
      {typeof digest === 'string' ? (
        <p className="mb-4 text-sm text-fg-muted">
          Ако се повтаря, пишете ни с този код: <code className="text-fg">{digest}</code>
        </p>
      ) : null}
      <div className="flex items-center gap-4">
        <Button inline onClick={() => retry()}>
          Опитай отново
        </Button>
        <Link href="/" className="text-accent underline">
          Към началото
        </Link>
      </div>
    </div>
  );
}
