/** Sign-in events and the rules for a new password (ADR-0071). */

export const SIGN_IN_EVENT_LABEL = {
  password_ok: 'Вярна парола, чака код',
  sign_in: 'Вход',
  password_wrong: 'Грешна парола',
  code_wrong: 'Грешен код',
  too_many: 'Спрян след много грешни опити',
  sign_out: 'Изход',
  password_changed: 'Сменена парола',
  password_reset: 'Нова парола през имейл',
  two_factor_enabled: 'Включена двуфакторна защита',
  two_factor_replaced: 'Нов телефон за кодовете',
  session_ended: 'Прекратена сесия',
  sessions_ended: 'Изход от другите устройства',
  sessions_ended_by_owner: 'Сесиите са прекратени от собственика',
  two_factor_reset_by_owner: 'Защитата е нулирана от собственика',
  two_factor_reset_by_support: 'Защитата е нулирана от поддръжката',
} as const;
export type SignInEvent = keyof typeof SIGN_IN_EVENT_LABEL;

export const SIGN_IN_METHOD_LABEL = {
  totp: 'с код от приложението',
  backup_code: 'с резервен код',
  email_link: 'през връзка от имейл',
} as const;
export type SignInMethod = keyof typeof SIGN_IN_METHOD_LABEL;

export const signInEventLabel = (kind: string): string =>
  kind in SIGN_IN_EVENT_LABEL ? SIGN_IN_EVENT_LABEL[kind as SignInEvent] : kind;
/** How, where it says something: for a sign-in, and that a wrong code was a backup one. */
export function signInMethodLabel(kind: string, method: string | null): string {
  if (kind === 'code_wrong') return method === 'backup_code' ? '(резервен)' : '';
  return kind === 'sign_in' && method !== null && method in SIGN_IN_METHOD_LABEL
    ? SIGN_IN_METHOD_LABEL[method as SignInMethod]
    : '';
}

/** Browser and system from the User-Agent header, for people; never the header itself. */
export function deviceLabel(ua: string | null | undefined): string {
  if (!ua) return 'Неизвестно устройство';
  const first = (list: readonly (readonly [RegExp, string])[], other: string) =>
    list.find(([re]) => re.test(ua))?.[1] ?? other;
  const browser = first(
    [
      [/Edg\//, 'Edge'],
      [/Firefox\//, 'Firefox'],
      [/Chrome\//, 'Chrome'],
      [/Safari\//, 'Safari'],
    ],
    'Браузър',
  );
  const os = first(
    [
      [/Windows/, 'Windows'],
      [/iPhone|iPad/, 'iOS'],
      [/Mac OS X/, 'macOS'],
      [/Android/, 'Android'],
      [/Linux/, 'Linux'],
    ],
    '',
  );
  return os ? `${browser} на ${os}` : browser;
}

/** Words anyone would try first here (ASVS 6.1.2). */
export const PASSWORD_WORDS = [
  'kantora',
  'кантора',
  'schetovod',
  'счетовод',
  'accountant',
  'accounting',
  'parola',
  'парола',
  'password',
  'qwerty',
  'administrator',
  'admin',
] as const;
const MIN_REST = 6;

/**
 * A password made of the name of the person, their e-mail or a word of this program is easy to
 * guess, however long it is. What remains without those words, repetitions and runs like 1234 has
 * to have at least six different characters.
 */
export function guessablePassword(password: string, about: readonly string[] = []): boolean {
  const own = about.flatMap((a) => a.toLowerCase().split(/[^\p{L}\p{N}]+/u));
  const words = [...PASSWORD_WORDS, ...own.filter((w) => w.length >= 4)].sort(
    (a, b) => b.length - a.length,
  );
  let rest = password.toLowerCase();
  for (const w of words) rest = rest.replaceAll(w, '');
  const chars = [...rest];
  const kept = chars.filter((ch, i) => {
    const step = (ch.codePointAt(0) ?? 0) - (chars[i - 1]?.codePointAt(0) ?? -9);
    return Math.abs(step) > 1;
  });
  return new Set(kept).size < MIN_REST;
}
