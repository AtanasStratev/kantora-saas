import type { Metadata } from 'next';
import { formatDate } from '@kantora/domain';
import Link from '@/components/Link';
import { LEGAL_DOCUMENTS, type LegalDocument } from './documents';
import { parseLegal, type Span } from './markup';

function document(path: LegalDocument['path']): LegalDocument {
  const found = LEGAL_DOCUMENTS.find((d) => d.path === path);
  if (!found) throw new Error(`No legal text for ${path}`);
  return found;
}

export function legalMetadata(path: LegalDocument['path']): Metadata {
  const d = document(path);
  // A draft is not for the search engines.
  return { title: `${d.title} — Кантора`, ...(d.inForceFrom ? {} : { robots: { index: false } }) };
}

function Spans({ spans }: { spans: Span[] }) {
  return spans.map((s, i) => {
    if (s.kind === 'bold') return <strong key={i}>{s.text}</strong>;
    if (s.kind === 'blank')
      return (
        <span key={i} className="border-b border-dashed border-line-strong text-fg-muted">
          [{s.text}]
        </span>
      );
    return s.text;
  });
}

export function LegalPage({ path }: { path: LegalDocument['path'] }) {
  const d = document(path);
  return (
    <main className="mx-auto max-w-3xl px-6 py-10 leading-relaxed">
      <nav aria-label="Правни текстове" className="mb-6 flex flex-wrap gap-x-4 text-sm">
        <Link className="py-1 text-accent underline" href="/">
          Кантора
        </Link>
        {LEGAL_DOCUMENTS.map((other) => (
          <Link
            key={other.path}
            className="py-1 text-accent underline"
            href={other.path}
            aria-current={other.path === path ? 'page' : undefined}
          >
            {other.title}
          </Link>
        ))}
      </nav>
      <p role="note" className="mb-6 rounded border border-line-strong px-3 py-2 text-sm">
        {d.inForceFrom ? (
          `В сила от ${formatDate(d.inForceFrom)} г.`
        ) : (
          <>
            <strong>Проект, който още не е в сила.</strong> Чака преглед от юрист. Местата в скоби
            не са попълнени.
          </>
        )}
      </p>
      {parseLegal(d.source).map((b, i) => {
        if (b.kind === 'title')
          return (
            <h1 key={i} className="mb-4 text-2xl font-semibold">
              <Spans spans={b.spans} />
            </h1>
          );
        if (b.kind === 'heading')
          return (
            <h2 key={i} className="mt-8 mb-2 text-lg font-semibold">
              <Spans spans={b.spans} />
            </h2>
          );
        if (b.kind === 'list')
          return (
            <ul key={i} className="mb-3 list-disc pl-6">
              {b.items.map((item, j) => (
                <li key={j} className="mb-1">
                  <Spans spans={item} />
                </li>
              ))}
            </ul>
          );
        if (b.kind === 'table')
          return (
            <table key={i} className="mb-4 w-full border-collapse text-sm">
              <thead>
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j} scope="col" className="border border-line px-2 py-1 text-left">
                      <Spans spans={c} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, j) => (
                  <tr key={j}>
                    {r.map((c, k) => (
                      <td key={k} className="border border-line px-2 py-1 align-top">
                        <Spans spans={c} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        return (
          <p key={i} className="mb-3">
            <Spans spans={b.spans} />
          </p>
        );
      })}
    </main>
  );
}

/** Under the sign-in and registration forms; `site` is the public address when shown in the panel. */
export function LegalLinks({ site = '' }: { site?: string }) {
  return (
    <p className="mt-4 flex justify-center gap-4 text-xs">
      {LEGAL_DOCUMENTS.map((d) => (
        <a key={d.path} className="py-1 text-accent underline" href={`${site}${d.path}`}>
          {d.title}
        </a>
      ))}
    </p>
  );
}
