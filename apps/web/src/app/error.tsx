'use client';
import { ErrorView } from '@/components/ErrorView';

export default function RootError(props: { error: unknown; retry: () => void }) {
  return (
    <main className="mx-auto mt-24 max-w-xl p-6">
      <ErrorView {...props} />
    </main>
  );
}
