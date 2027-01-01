'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { saveHiddenColumns } from '@/lib/lists/columns';

/** Which columns to show. Kept for the person, and the file has the same ones. */
export function ColumnPicker({
  list,
  columns,
  hidden,
}: {
  list: string;
  columns: { key: string; header: string }[];
  hidden: string[];
}) {
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(hidden);
  const [error, setError] = useState(false);
  const [, start] = useTransition();

  useEffect(() => {
    if (!open) return;
    function onMouse(e: MouseEvent) {
      if (!(e.target instanceof Node && box.current?.contains(e.target))) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    }
    document.addEventListener('mousedown', onMouse);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onMouse);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function toggle(key: string, show: boolean) {
    const next = show ? now.filter((k) => k !== key) : [...now, key];
    setNow(next);
    start(async () => {
      const saved = await saveHiddenColumns(list, next);
      setError(!saved);
      if (!saved) setNow(now);
      router.refresh();
    });
  }

  return (
    <div ref={box} className="relative">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="rounded border border-line px-2 py-0.5 text-sm"
      >
        Колони
      </button>
      {open ? (
        <fieldset className="absolute right-0 z-20 mt-1 w-56 rounded border border-line-strong bg-surface-raised p-3 text-sm shadow-lg">
          <legend className="sr-only">Показани колони</legend>
          {columns.map((c) => (
            <label key={c.key} className="flex items-center gap-2 py-0.5">
              <input
                type="checkbox"
                checked={!now.includes(c.key)}
                onChange={(e) => toggle(c.key, e.target.checked)}
              />
              {c.header}
            </label>
          ))}
          {error ? (
            <p role="alert" className="mt-1 text-xs text-negative">
              Изборът не е запазен. Опитайте пак.
            </p>
          ) : null}
        </fieldset>
      ) : null}
    </div>
  );
}
