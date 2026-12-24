import { describe, expect, it } from 'vitest';
import {
  SAFT_NOMENCLATURE_KINDS,
  isSaftNomenclatureKind,
  saftKindLabel,
} from './saft-nomenclature';

describe('SAF-T nomenclature kinds', () => {
  it('are unique and recognised', () => {
    const kinds = SAFT_NOMENCLATURE_KINDS.map((k) => k.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(kinds).toHaveLength(15);
    expect(isSaftNomenclatureKind('account')).toBe(true);
    expect(isSaftNomenclatureKind('nope')).toBe(false);
    expect(saftKindLabel('uom')).toBe('Мерни единици');
  });
});
