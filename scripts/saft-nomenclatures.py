"""Generate the SAF-T nomenclature migration from the official NRA workbook.

Source: docs/legal/saf-t/SAF-T_BG_Structure_Definition_V_1.0.3.xlsx (Приложение 2 към
Заповед З-ЦУ-30-1797/13.10.2026; SHA-256 in docs/legal/README.md). Nothing is typed by hand:
every code and name below is read from the workbook cell by cell (ADR-0054).

Run (needs openpyxl; -I keeps the untrusted docs folder off the import path):
  python -I scripts/saft-nomenclatures.py docs/legal/saf-t/SAF-T_BG_Structure_Definition_V_1.0.3.xlsx \
      db/migrations/20261225100000_saft_nomenclatures.sql
"""

import hashlib
import json
import re
import sys
from decimal import Decimal

import openpyxl

VERSION = '1.0.3'
VALID_FROM = '2026-11-01'
SOURCE_URL = 'https://nra.bg/wps/portal/nra/proekti/sistema-za-schetovodno-otchitane'
SOURCE_REF = (
    'Приложение 2 към Заповед № З-ЦУ-30-1797/13.10.2026 г. на изпълнителния директор на НАП '
    '(SAF-T_BG_Structure_Definition_V_1.0.3.xlsx, в сила от 01.11.2026 г.)'
)
SOURCE_FILE = 'docs/legal/saf-t/SAF-T_BG_Structure_Definition_V_1.0.3.xlsx'
VERIFIED_AT = '2026-12-25'


def text(v):
    """A cell as text exactly as shown: integers without '.0', decimals without float noise."""
    if v is None:
        return ''
    if isinstance(v, bool):
        raise ValueError(f'unexpected boolean cell {v!r}')
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        if v.is_integer():
            return str(int(v))
        return str(Decimal(repr(v)))
    return re.sub(r'\s+', ' ', str(v)).strip()


def rows(ws):
    return [[text(c) for c in r] for r in ws.iter_rows(values_only=True)]


def header_index(table, *labels):
    """Row index and column indexes of the first row that contains every label (prefix match)."""
    for i, r in enumerate(table):
        cols = []
        for lab in labels:
            hit = [j for j, c in enumerate(r) if c.startswith(lab)]
            if not hit:
                break
            cols.append(hit[0])
        else:
            return i, cols
    raise ValueError(f'header {labels} not found')


def add(out, kind, code, name, name_en=None, group=None, attrs=None):
    if not code or not name:
        raise ValueError(f'{kind}: empty code or name ({code!r}, {name!r})')
    key = (kind, code)
    if key in out['seen']:
        if out['seen'][key] == (name, name_en, group, attrs):
            return  # exact repeat in the source (kept once)
        raise ValueError(f'{kind}: duplicate code {code!r} with different content')
    out['seen'][key] = (name, name_en, group, attrs)
    out['items'].append((kind, code, name, name_en, group, attrs))


def accounts(wb, out):
    t = rows(wb['NRA_Nom_Accounts'])
    h, (ci, di) = header_index(t, 'Сметка', 'Описание')
    section = group = None
    for r in t[h + 1:]:
        code, desc = r[ci], r[di]
        if not code and not desc:
            continue
        if not code:
            if desc.lower().startswith('раздел'):
                section, group = desc, None
            else:
                group = desc  # "група 10: Капитал", "26 Провизии…", "Разходи за материали"
            continue
        if not re.fullmatch(r'[1-9][0-9]{2,4}', code):
            raise ValueError(f'account code {code!r}')
        name = desc[len(code):].strip() if desc.startswith(code + ' ') else desc
        add(out, 'account', code, name, group=group, attrs={'section': section})


def taxes(wb, out):
    t = rows(wb['TAX-IMP'])
    h, (ti, tn, ci, di, ri, ni) = header_index(t, 'ВИД', 'ДАНЪК', 'КОД', 'ОПИСАНИЕ', 'СТАВКА', 'ЗАБЕЛЕЖКА')
    body = [r for r in t[h + 1:] if any(r)]
    # The type of a code is its first three digits; the type's name is on the row that starts
    # the type (915010 is printed one row above its type row, so position is not used).
    type_names = {r[ti]: r[tn] for r in body if r[ti]}
    for r in body:
        code = r[ci]
        if not re.fullmatch(r'[0-9]{6}', code) or code[:3] not in type_names:
            raise ValueError(f'tax row {r!r}')
        tax_type, tax_type_name = code[:3], type_names[code[:3]]
        attrs = {'taxType': tax_type, 'taxTypeName': tax_type_name}
        if r[ri]:
            attrs['rate'] = r[ri]
        if r[ni]:
            attrs['note'] = r[ni]
        add(out, 'tax', code, r[di], group=tax_type_name, attrs=attrs)


def simple(wb, out, sheet, kind, code_label, name_label, pattern):
    t = rows(wb[sheet])
    h, (ci, ni) = header_index(t, code_label, name_label)
    for r in t[h + 1:]:
        code, name = r[ci], r[ni]
        if not code and not name:
            continue
        if not re.fullmatch(pattern, code):
            continue  # explanatory rows under the header ("Кодове, използвани за…")
        add(out, kind, code, name)


def uom(wb, out):
    t = rows(wb['Unit of Measure'])
    h, (ci, ei, bi) = header_index(t, 'Код', 'Наименование (ENG)', 'Наименование (BG)')
    for r in t[h + 1:]:
        if not any(r):
            continue
        if not r[ci]:
            raise ValueError(f'unit without code: {r!r}')
        add(out, 'uom', r[ci], r[bi] or r[ei], name_en=r[ei] or None)


def payments(wb, out):
    t = rows(wb['Nom_PaymentMethod'])
    h, (mi, ki, di) = header_index(t, 'Код за начин', 'Код за механизъм', 'Описание')
    for r in t[h + 1:]:
        if not any(r):
            continue
        m = re.fullmatch(r'([0-9]{2}) - (.+)', r[mi])
        if not m or not re.fullmatch(r'[0-9]{2}', r[ki]):
            raise ValueError(f'payment row {r!r}')
        add(out, 'payment_method', m.group(1), m.group(2))
        add(out, 'payment_mechanism', r[ki], r[di], attrs={'paymentMethod': m.group(1)})


def countries(wb, out):
    t = rows(wb['ISO3166-1-CountryCodes'])
    h, (ci, ni) = header_index(t, 'Код', 'Наименование')
    for r in t[h + 1:]:
        if re.fullmatch(r'[A-Z]{2}', r[ci]):
            add(out, 'country', r[ci], r[ni])


def regions(wb, out):
    t = rows(wb['ISO3166-2BG - Area Codes'])
    h, (ci, ni) = header_index(t, 'Код', 'Наименование')
    for r in t[h + 1:]:
        if re.fullmatch(r'BG-[0-9]{2}', r[ci]):
            add(out, 'region', r[ci], r[ni])


def currencies(wb, out):
    t = rows(wb['ISO4217CurrCodes'])
    h, (ci, ni_, di, nm, ti) = header_index(
        t, 'Азбучно кодиране', 'Цифров код', 'Брой цифри', 'Валута', 'Територ'
    )
    for r in t[h + 1:]:
        if not re.fullmatch(r'[A-Z]{3}', r[ci]):
            continue
        add(out, 'currency', r[ci], r[nm], attrs={'numeric': r[ni_], 'minorUnits': r[di], 'territory': r[ti]})


def iban(wb, out):
    t = rows(wb['IBAN-ISO13616-1997'])
    h, (ci, li, bi, fi) = header_index(t, 'Страна', 'Брой знаци', 'Формат на банков код', 'IBAN полета')
    for r in t[h + 1:]:
        if r[ci].startswith('В допълнение'):
            break  # the second table lists countries where IBAN is still in development
        if not r[ci]:
            continue  # continuation rows explain the letters of the format
        m = re.match(r'([A-Z]{2})kk', r[fi])
        if not m or not re.fullmatch(r'[0-9]{2}', r[li]):
            raise ValueError(f'IBAN row {r!r}')
        add(out, 'iban_format', m.group(1), r[ci], attrs={'length': r[li], 'bankCode': r[bi], 'format': r[fi]})


def cn8(wb, out):
    t = rows(wb['NC8_TARIC'])
    h, (si, gi, li, ci, di) = header_index(t, 'РАЗДЕЛ', 'ГЛАВА', 'Степен', 'Код по КН', 'Описание на стоката')
    for r in t[h + 1:]:
        if not any(r):
            continue
        code = r[ci]
        if not re.fullmatch(r'[0-9]{8}', code):
            raise ValueError(f'CN8 code {code!r}')
        heading, heading_name = r[gi + 2], r[gi + 3]
        add(out, 'cn8', code, r[di], group=f'{heading} {heading_name}'.strip(),
            attrs={'section': r[si], 'chapter': r[gi], 'level': r[li]})


def q(v):
    return 'NULL' if v is None else "'" + v.replace("'", "''") + "'"


def main(xlsx, target):
    raw = open(xlsx, 'rb').read()
    sha = hashlib.sha256(raw).hexdigest()
    wb = openpyxl.load_workbook(xlsx, read_only=True, data_only=True)
    out = {'items': [], 'seen': {}}
    accounts(wb, out)
    taxes(wb, out)
    simple(wb, out, 'Nom_Invoice_Types', 'invoice_type', 'Код', 'Наименование', r'[0-9]{2}')
    payments(wb, out)
    simple(wb, out, 'Stock movement', 'stock_movement', 'Код', 'Наименование', r'[0-9]{2,3}')
    simple(wb, out, 'AssetMovementTypes', 'asset_movement', 'Код', 'Описание', r'[0-9]{2,3}')
    simple(wb, out, 'VAT_TaxType', 'vat_tax_type', 'Код', 'Описание', r'[0-9]{6}')
    simple(wb, out, 'Nom_Inventory_Types', 'inventory_type', 'Код', 'Наименование', r'[0-9]{2}')
    uom(wb, out)
    countries(wb, out)
    regions(wb, out)
    currencies(wb, out)
    iban(wb, out)
    cn8(wb, out)

    items = sorted(out['items'], key=lambda i: (i[0], i[1]))
    # Content hash over the canonical item list: the same as app.saft_nomenclature_digest().
    def flat(a):
        return ','.join(f'{k}:{v}' for k, v in sorted(a.items())) if a else ''

    canon = '\n'.join('|'.join([k, c, n, ne or '', g or '', flat(a)]) for k, c, n, ne, g, a in items)
    content = hashlib.sha256(canon.encode('utf-8')).hexdigest()
    counts = {}
    for i in items:
        counts[i[0]] = counts.get(i[0], 0) + 1

    lines = [
        '-- migrate:up',
        '',
        '-- GENERATED by scripts/saft-nomenclatures.py from the official NRA workbook; do not edit.',
        f'-- Source: {SOURCE_FILE}',
        f'-- Source SHA-256: {sha}',
        f'-- Items: {len(items)} ' + json.dumps(counts, ensure_ascii=False, sort_keys=True),
        '-- Tables and rules: db/migrations/20261225090000_saft_nomenclature_tables.sql, ADR-0054.',
        '',
        'DO $$',
        'BEGIN',
        "  PERFORM set_config('app.system_actor', 'migration:saft-nomenclatures', true);",
        '  INSERT INTO app.saft_nomenclature_set',
        '    (version, valid_from, source_url, source_ref, source_file, source_sha256, item_count, content_sha256, verified_at)',
        f"  VALUES ({q(VERSION)}, DATE '{VALID_FROM}', {q(SOURCE_URL)}, {q(SOURCE_REF)}, {q(SOURCE_FILE)},",
        f"          '{sha}', {len(items)}, '{content}', DATE '{VERIFIED_AT}');",
        'END',
        '$$;',
        '',
    ]
    for start in range(0, len(items), 500):
        chunk = items[start:start + 500]
        lines.append('INSERT INTO app.saft_nomenclature (version, kind, code, name, name_en, group_name, attrs) VALUES')
        vals = []
        for k, c, n, ne, g, a in chunk:
            aj = json.dumps(a, ensure_ascii=False, sort_keys=True, separators=(',', ':')) if a else None
            vals.append(f"  ('{VERSION}', {q(k)}, {q(c)}, {q(n)}, {q(ne)}, {q(g)}, {q(aj) + '::jsonb' if aj else 'NULL'})")
        lines.append(',\n'.join(vals) + ';')
        lines.append('')
    lines += [
        "-- The loaded rows must hash to the value computed from the workbook.",
        'DO $$',
        'BEGIN',
        f"  IF app.saft_nomenclature_digest('{VERSION}') <> '{content}' THEN",
        "    RAISE EXCEPTION 'SAF-T nomenclature content hash mismatch';",
        '  END IF;',
        'END',
        '$$;',
        '',
        '-- migrate:down',
        '',
        'DO $$',
        'BEGIN',
        "  PERFORM set_config('app.system_actor', 'migration:saft-nomenclatures', true);",
        "  PERFORM set_config('app.saft_nomenclature_unload', 'on', true);",
        f"  DELETE FROM app.saft_nomenclature WHERE version = '{VERSION}';",
        f"  DELETE FROM app.saft_nomenclature_set WHERE version = '{VERSION}';",
        'END',
        '$$;',
        '',
    ]
    with open(target, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines))
    print(len(items), json.dumps(counts, ensure_ascii=False, sort_keys=True), content)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
