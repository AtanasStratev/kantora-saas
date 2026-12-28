import { formatDate } from './input-format';

/** The subscription of an office, in words (ADR-0072). The state itself comes from the database. */
type Facts = {
  status: string;
  state: 'ok' | 'grace' | 'read_only';
  until: string | null;
  readOnlyFrom: string | null;
};

/** Days before the end in which the owner is reminded. */
export const REMIND_DAYS = 14;

export function subscriptionLabel(s: Facts): string {
  if (s.status === 'suspended') return 'Спрян, само за четене';
  if (s.status === 'cancelled') return 'Прекратен, само за четене';
  if (s.state === 'read_only') return 'Изтекъл, само за четене';
  if (s.state === 'grace') {
    return `Изтекъл, само за четене от ${s.readOnlyFrom ? formatDate(s.readOnlyFrom) : '—'}`;
  }
  return s.status === 'trial' ? 'Пробен' : 'Платен';
}

/** What everyone in the office is told on every page, or null. */
export function subscriptionNotice(
  s: Facts & { daysLeft: number | null },
  owner: boolean,
): { strong: string; text: string } | null {
  const until = s.until ? formatDate(s.until) : '';
  if (s.state === 'read_only') {
    const why =
      s.status === 'suspended' || s.status === 'cancelled'
        ? 'Абонаментът е спрян.'
        : `Абонаментът изтече на ${until} г.`;
    return {
      strong: 'Кантората е само за четене.',
      text: `${why} Справките и експортът работят; нищо не се изтрива.`,
    };
  }
  if (s.state === 'grace') {
    return {
      strong: `Абонаментът изтече на ${until} г.`,
      text: `Всичко работи, но от ${s.readOnlyFrom ? formatDate(s.readOnlyFrom) : ''} г. кантората става само за четене.`,
    };
  }
  if (owner && s.daysLeft !== null && s.daysLeft <= REMIND_DAYS) {
    return { strong: `Абонаментът е до ${until} г.`, text: 'Удължете го навреме.' };
  }
  return null;
}

export const PANEL_ACTION_LABEL: Record<string, string> = {
  operator_added: 'Добавен служебен профил',
  operator_removed: 'Премахнат служебен профил',
  term: 'Сменен срок',
  suspended: 'Спиране',
  resumed: 'Пускане отново',
  payment: 'Записано плащане',
  payment_annulled: 'Анулирано плащане',
  two_factor_reset: 'Нулирана защита на човек',
};
