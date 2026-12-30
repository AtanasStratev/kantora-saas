import { DATA_PROCESSING } from './data-processing';
import { PRIVACY } from './privacy';
import { TERMS } from './terms';

/**
 * The public legal texts (ADR-0075). `inForceFrom` is set only after a lawyer has reviewed the
 * text and no [[blank]] is left; until then the page says that it is a draft.
 */
export type LegalDocument = {
  path: '/terms' | '/privacy' | '/data-processing';
  title: string;
  source: string;
  inForceFrom: string | null;
};

export const LEGAL_DOCUMENTS: readonly LegalDocument[] = [
  { path: '/terms', title: 'Общи условия', source: TERMS, inForceFrom: null },
  { path: '/privacy', title: 'Поверителност', source: PRIVACY, inForceFrom: null },
  {
    path: '/data-processing',
    title: 'Обработване на данни',
    source: DATA_PROCESSING,
    inForceFrom: null,
  },
];
