import Link from '@/components/Link';

/** Also shown for a record the person has no access to: it does not say which of the two. */
export function NotFoundView() {
  return (
    <div className="max-w-xl">
      <h1 className="mb-2 text-xl font-semibold">Няма такава страница</h1>
      <p className="mb-4 text-sm">
        Адресът е сгрешен, записът е изтрит или е на друга фирма, или нямате достъп до него.
      </p>
      <Link href="/" className="text-accent underline">
        Към началото
      </Link>
    </div>
  );
}
