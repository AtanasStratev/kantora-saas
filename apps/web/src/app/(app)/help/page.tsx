import Link from '@/components/Link';
import { Kbd } from '@/components/ui';
import { HELP_GROUPS, HELP_TOPICS } from '@/help/topics';

export default function HelpPage() {
  return (
    <div className="max-w-5xl">
      <h1 className="mb-1 text-xl font-semibold">Помощ</h1>
      <p className="mb-6 text-sm text-fg-muted">
        <Kbd>F1</Kbd> отваря помощта за екрана, на който сте. Търсене във всички теми:{' '}
        <Kbd>Ctrl</Kbd>+<Kbd>K</Kbd>. Всички клавиши: <Kbd>?</Kbd>
      </p>
      <div className="grid gap-x-8 gap-y-6 md:grid-cols-2 xl:grid-cols-3">
        {HELP_GROUPS.map((g) => (
          <section key={g} aria-label={g}>
            <h2 className="mb-1 font-semibold">{g}</h2>
            <ul className="flex flex-col text-sm">
              {HELP_TOPICS.filter((t) => t.group === g).map((t) => (
                <li key={t.id}>
                  <Link className="inline-block py-1 text-accent underline" href={`/help/${t.id}`}>
                    {t.title}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
