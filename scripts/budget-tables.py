"""Reads the two tables of the yearly social insurance budget (Закон за бюджета на ДОО) from the
saved page of Държавен вестник and prints them as the JSON kept in app.legal_parameter:

  python -I -X utf8 scripts/budget-tables.py <page.html>

  min_insurable_income_table  приложение № 1: rows × 9 groups of occupations
  work_accident_rate_table    приложение № 2: per cent by division of КИД

It stops when the shape is not the expected one, so a changed layout is looked at by a person.
The steps for a new year are in docs/runbooks/law-changes.md.
"""
import json
import re
import sys
from decimal import Decimal
from html.parser import HTMLParser


class Tables(HTMLParser):
    """Every table as rows of cell texts, with the text that stands before it."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables, self.stack, self.before = [], [], ""

    def handle_starttag(self, tag, attrs):
        if tag == "table":
            self.stack.append({"before": self.before[-400:], "rows": [], "cell": None})
        elif self.stack and tag == "tr":
            self.stack[-1]["rows"].append([])
        elif self.stack and tag in ("td", "th"):
            t = self.stack[-1]
            t["cell"] = ""
            for name, value in attrs:
                if name in ("colspan", "rowspan") and value not in (None, "", "1"):
                    t.setdefault("spans", []).append((len(t["rows"]), name, value))

    def handle_endtag(self, tag):
        if not self.stack:
            return
        t = self.stack[-1]
        if tag in ("td", "th") and t["cell"] is not None:
            if not t["rows"]:
                t["rows"].append([])
            t["rows"][-1].append(re.sub(r"\s+", " ", t["cell"].replace("\xa0", " ")).strip())
            t["cell"] = None
        elif tag == "table":
            self.tables.append(self.stack.pop())

    def handle_data(self, data):
        if self.stack and self.stack[-1]["cell"] is not None:
            self.stack[-1]["cell"] += data
        self.before = (self.before + data)[-2000:]


def amount(cell):
    if cell == "":
        return None
    if not re.fullmatch(r"\d[\d ]*,\d{2}", cell):
        sys.exit(f"not an amount: {cell!r}")
    return f"{Decimal(cell.replace(' ', '').replace(',', '.')):.2f}"


def main():
    raw = open(sys.argv[1], "rb").read()
    charset = re.search(rb"charset=[\"']?([\w-]+)", raw[:4000])
    parser = Tables()
    parser.feed(raw.decode(charset.group(1).decode() if charset else "utf-8"))

    income, accident, groups = [], [], None
    for table in parser.tables:
        rows = table["rows"]
        for row in rows:
            if len(row) >= 13 and "Ръководители" in row[4]:
                groups = row[4:13]
        if groups and not income:
            for row in rows:
                if len(row) == 13 and re.fullmatch(r"\d{1,2}", row[0]) and not re.fullmatch(r"\d", row[4]):
                    label = " ".join(x for x in row[1:4] if x)
                    income.append({"n": int(row[0]), "label": label, "amounts": [amount(x) for x in row[4:13]]})
        if any("Осигурителна вноска (%)" in cell for row in rows[:3] for cell in row):
            for row in rows:
                if len(row) == 3 and re.fullmatch(r"\d{2}", row[0]) and re.fullmatch(r"\d,\d", row[2]):
                    accident.append({"kid": row[0], "name": row[1], "rate": row[2].replace(",", ".")})

    if not groups or [r["n"] for r in income] != list(range(1, len(income) + 1)) or len(income) < 80:
        sys.exit(f"приложение № 1: unexpected shape, {len(income)} rows, groups {groups}")
    if len(accident) < 80 or len({r['kid'] for r in accident}) != len(accident):
        sys.exit(f"приложение № 2: unexpected shape, {len(accident)} rows")
    print(json.dumps({
        "min_insurable_income_table": {"currency": "EUR", "groups": groups, "rows": income},
        "work_accident_rate_table": {"classification": "КИД-2025", "rows": accident},
    }, ensure_ascii=False))


main()
