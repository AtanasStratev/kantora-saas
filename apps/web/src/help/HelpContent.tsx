import type { ReactNode } from 'react';
import type { HelpTopic } from './topics';

/** The body of a topic: the same in the window opened by F1 and on its own page. */
export function HelpContent({
  topic,
  related,
}: {
  topic: HelpTopic;
  /** Links to the topics in `see`: buttons in the window, plain links on the page. */
  related: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 text-sm">
      {topic.steps ? (
        <ol className="flex list-decimal flex-col gap-2 pl-5">
          {topic.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      ) : null}
      {topic.notes ? (
        <section>
          <h2 className="mb-1 font-semibold">Добре е да знаете</h2>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {topic.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {topic.see ? (
        <section>
          <h2 className="mb-1 font-semibold">Свързани теми</h2>
          {related}
        </section>
      ) : null}
    </div>
  );
}
