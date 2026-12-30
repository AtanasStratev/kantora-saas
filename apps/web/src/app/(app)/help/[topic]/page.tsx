import { notFound } from 'next/navigation';
import Link from '@/components/Link';
import { HelpContent } from '@/help/HelpContent';
import { helpTopic } from '@/help/topics';

export default async function HelpTopicPage({ params }: { params: Promise<{ topic: string }> }) {
  const topic = helpTopic((await params).topic);
  if (!topic) notFound();
  const screen = topic.screens.find((s) => s !== '/' && !s.includes('[') && !s.startsWith('/help'));
  return (
    <article className="max-w-2xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/help">
          ← Помощ
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">{topic.title}</h1>
      <p className="mb-4 text-fg-muted">{topic.intro}</p>
      <HelpContent
        topic={topic}
        related={
          <ul className="flex flex-col">
            {(topic.see ?? []).map((id) => (
              <li key={id}>
                <Link className="inline-block py-1 text-accent underline" href={`/help/${id}`}>
                  {helpTopic(id)?.title}
                </Link>
              </li>
            ))}
          </ul>
        }
      />
      {screen ? (
        <p className="mt-6 text-sm">
          <Link className="text-accent underline" href={screen}>
            Към екрана
          </Link>
        </p>
      ) : null}
    </article>
  );
}
