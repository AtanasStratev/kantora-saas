'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Select } from '@/components/Select';
import { Button, ErrorText, Field } from '@/components/ui';
import { askForExport } from './actions';

const OFFICE = 'office';

export function ExportForm({
  companies,
  selected,
  wholeOffice,
  running,
  finished,
}: {
  companies: { id: string; name: string }[];
  selected: string | null;
  /** The owner may take the whole office. */
  wholeOffice: boolean;
  /** The newest download has not finished yet. */
  running: boolean;
  /** Downloads that reached their end. */
  finished: string[];
}) {
  const router = useRouter();
  const [what, setWhat] = useState(selected ?? (wholeOffice ? OFFICE : (companies[0]?.id ?? '')));
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const done = asked !== null && finished.includes(asked);
  // The list below follows the download: looked at again until its end is recorded.
  const waiting = running || (asked !== null && !done);

  useEffect(() => {
    if (!waiting) return;
    const t = window.setInterval(() => router.refresh(), 3000);
    return () => window.clearInterval(t);
  }, [waiting, router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setAsked(null);
    setBusy(true);
    const r = await askForExport({ companyId: what === OFFICE ? null : what, password });
    setBusy(false);
    setPassword('');
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    // An attachment: the page stays.
    window.location.assign(`/data-export?id=${r.id}`);
    setAsked(r.id);
  }

  return (
    <form method="post" onSubmit={submit} className="max-w-md">
      <Select
        label="Какво да съдържа"
        options={[
          ...(wholeOffice ? [{ value: OFFICE, label: 'Цялата кантора, всички фирми' }] : []),
          ...companies.map((c) => ({ value: c.id, label: c.name })),
        ]}
        value={what}
        onValueChange={setWhat}
      />
      <Field
        label="Вашата парола"
        id="export-password"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        required
      />
      <ErrorText>{error}</ErrorText>
      <Button type="submit" inline disabled={busy || what === ''}>
        {busy ? 'Проверка…' : 'Свали данните'}
      </Button>
      <p role="status" className="mt-2 text-sm text-fg-muted">
        {done
          ? 'Файлът е готов. Отворете го и вижте дали всичко е вътре.'
          : asked
            ? 'Свалянето започна. Не затваряйте браузъра, докато файлът не е готов.'
            : ''}
      </p>
    </form>
  );
}
