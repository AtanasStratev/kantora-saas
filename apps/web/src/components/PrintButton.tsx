'use client';
import { Button } from './ui';

/** Opens the browser's print dialog (the page has print styles). */
export function PrintButton({ label = 'Печат' }: { label?: string }) {
  return (
    <Button inline variant="secondary" onClick={() => window.print()} className="print:hidden">
      {label}
    </Button>
  );
}
