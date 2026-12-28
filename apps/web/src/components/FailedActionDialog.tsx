'use client';
import * as RD from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
import { Button } from './ui';

type Failure = { code: string | null; offline: boolean };

/** A call to the server that ended without an answer for the form, or null for anything else. */
function failureOf(reason: unknown): Failure | null {
  if (!(reason instanceof Error)) return null;
  const digest = (reason as { digest?: unknown }).digest;
  if (typeof digest === 'string') {
    return digest.startsWith('NEXT_') ? null : { code: digest, offline: false };
  }
  // The page was open while a new version of the program was installed.
  if (reason.name === 'UnrecognizedActionError') return { code: null, offline: false };
  if (reason instanceof TypeError && /fetch|network|load failed/i.test(reason.message)) {
    return { code: null, offline: true };
  }
  return null;
}

/**
 * One place for every form (ADR-0069): a form waits for the answer of the server and shows its
 * message; when the call itself fails there is no answer, and without this the button would say
 * „Запис…“ for ever. What was typed stays on the page under the dialog.
 */
export function FailedActionDialog() {
  const [failure, setFailure] = useState<Failure | null>(null);
  useEffect(() => {
    const onRejection = (e: PromiseRejectionEvent) => {
      const f = failureOf(e.reason);
      if (f) setFailure(f);
    };
    window.addEventListener('unhandledrejection', onRejection);
    return () => window.removeEventListener('unhandledrejection', onRejection);
  }, []);

  return (
    <RD.Root open={failure !== null} onOpenChange={(o) => (o ? undefined : setFailure(null))}>
      <RD.Portal>
        <RD.Overlay className="fixed inset-0 z-40 bg-overlay" />
        <RD.Content
          role="alertdialog"
          className="fixed top-1/3 left-1/2 z-50 w-[28rem] max-w-[90vw] -translate-x-1/2 rounded border border-line-strong bg-surface-raised p-5 text-fg"
        >
          <RD.Title className="mb-2 text-lg font-semibold">Действието не завърши</RD.Title>
          <RD.Description className="mb-4 text-sm">
            {failure?.offline
              ? 'Няма връзка със сървъра. '
              : 'Възникна грешка при нас или програмата е обновена. '}
            Презаредете страницата и проверете дали е записано, преди да опитате отново. Ако искате
            да препишете въведеното, първо затворете този прозорец.
          </RD.Description>
          {failure?.code ? (
            <p className="mb-4 text-sm text-fg-muted">
              Ако се повтаря, пишете ни с този код: <code className="text-fg">{failure.code}</code>
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <RD.Close asChild>
              <Button variant="secondary" inline>
                Затвори
              </Button>
            </RD.Close>
            <Button inline onClick={() => window.location.reload()}>
              Презареди страницата
            </Button>
          </div>
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}
