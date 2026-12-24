"""
Expected payroll of the demo company (ADR-0053), written apart from the program: it does not
import or call any of its code. It reads the CSV files of a pilot directory and writes
rezultati.csv. Numbers are taken from the texts in docs/legal/payroll/ (cited at each).

    python -I scripts/pilot-expected.py docs/pilot/demo-company

Covers January-July 2026 only (the parameters of ЗБДОО 2026, чл. 9, т. 1).
"""

import csv
import sys
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal, getcontext
from pathlib import Path

getcontext().prec = 50
D = Decimal
CENT = D("0.01")


def r2(x: Decimal) -> Decimal:
    """ЗВЕРБ-style rounding: two decimals, half up."""
    return x.quantize(CENT, rounding=ROUND_HALF_UP)


# --- Parameters, January-July 2026 -----------------------------------------------------------
# ПМС № 243/2025, член единствен, ал. 1: минимална месечна работна заплата 620,20 евро.
MIN_WAGE = D("620.20")
# ЗБДОО 2026, чл. 9, т. 1, б. „б“ и „в“: самоосигуряващи се 550,66; максимален доход 2 111,64.
MIN_SELF = D("550.66")
MAX_INCOME = D("2111.64")
# ЗБДОО 2026, приложение № 1, ред 70 (K, M, N, O): 550,66 за всички групи професии.
MIN_INCOME_ROW = {70: [D("550.66")] * 9}
# ЗБДОО 2026, приложение № 2: КИД 69 „Юридически и счетоводни дейности“ 0,4 %.
TZPB = {"69": D("0.4")}
# КСО, чл. 6, ал. 1, т. 1 „а“ 17,8 / т. 2 „а“ 12,8; т. 4 +2 пункта (0,56 + 0,44 два пъти);
# ал. 3, т. 8: 9,9 / 7,9 (родени преди 1960); т. 9: 7,1 / 5,7 (след 1959).
PENSION_BEFORE_1960 = (D("9.9") + D("1.12"), D("7.9") + D("0.88"))  # employer, employee
PENSION_AFTER_1959 = (D("7.1") + D("1.12"), D("5.7") + D("0.88"))
# КСО, чл. 6, ал. 1, т. 5 (3,5) и т. 6 (1); ал. 3, т. 7: 60:40.
ILLNESS = (D("2.1"), D("1.4"))
UNEMPLOYMENT = (D("0.6"), D("0.4"))
# КСО, чл. 157, ал. 1, т. 1 „в“ 5 %; ал. 3: 2,8 / 2,2; само за родените след 1959 (чл. 127).
UPF = (D("2.8"), D("2.2"))
# ЗБНЗОК 2026, чл. 2: 8 %; ЗЗО, чл. 40, ал. 1, т. 1: 60:40.
HEALTH = (D("4.8"), D("3.2"))
# ЗБДОО 2026, чл. 15, ал. 1: ГВРС 0 за 2026 г.
# ЗДДФЛ, чл. 42, ал. 4 и чл. 48: 10 %.
TAX = D("10")
# КСО, чл. 40, ал. 5: първите два работни дни, 70 %.
SICK_DAYS, SICK_PCT = 2, D("70")
# ЗДБРБ 2026, ПЗР § 3, ал. 4: месечно облекчение за деца.
CHILD = {0: D("0"), 1: D("255.65"), 2: D("511.29"), 3: D("766.94")}
CHILD_DISABLED = D("511.29")
# КТ, чл. 154, ал. 1 (празниците; Великден 2026 г. е на 12 април) и ал. 2 (празник в събота
# или неделя: следващият работен ден е неприсъствен); 2 януари: неприсъствен ден по ал. 3
# (решение на МС за въвеждането на еврото). Всички дни на годината, не само януари-март:
# средният брой работни дни по НСОРЗ, чл. 18, ал. 1 е за цялата година.
HOLIDAYS = {
    date(2026, 1, 1), date(2026, 1, 2), date(2026, 3, 3),
    date(2026, 4, 10), date(2026, 4, 11), date(2026, 4, 12), date(2026, 4, 13),
    date(2026, 5, 1), date(2026, 5, 6), date(2026, 5, 24), date(2026, 5, 25),
    date(2026, 9, 6), date(2026, 9, 7), date(2026, 9, 22),
    date(2026, 12, 24), date(2026, 12, 25), date(2026, 12, 26), date(2026, 12, 28),
}


def working_days(y: int, m: int) -> list[date]:
    d, out = date(y, m, 1), []
    while d.month == m:
        if d.weekday() < 5 and d not in HOLIDAYS:
            out.append(d)
        d += timedelta(days=1)
    return out


def year_working_days(y: int) -> int:
    return sum(len(working_days(y, m)) for m in range(1, 13))


def parse_date(s: str) -> date:
    dd, mm, yy = s.strip().split(".")
    return date(int(yy), int(mm), int(dd))


def money(s: str) -> Decimal:
    return D(s.replace(" ", "").replace(",", "."))


def read(dir_: Path, name: str) -> list[dict]:
    p = dir_ / name
    if not p.exists():
        return []
    with p.open(encoding="utf-8-sig", newline="") as f:
        return [{k.strip().lower(): (v or "").strip() for k, v in row.items()} for row in csv.DictReader(f, delimiter=";")]


def main(dir_: Path, months: list[tuple[int, int]]) -> None:
    firm = read(dir_, "firma.csv")[0]
    row, kid = int(firm["ред_дейност"]), firm["кид"]
    people = read(dir_, "sluzhiteli.csv")
    absences = read(dir_, "otsastviya.csv")
    decl = {x["код"]: x for x in read(dir_, "deca.csv")}

    out = []
    for p in people:
        code = p["код"]
        salary, pct, hours = money(p["заплата"]), D(p["клас_процент"] or "0"), int(p["часа"])
        start = parse_date(p["договор_от"])
        end = parse_date(p["договор_до"]) if p["договор_до"] else None
        before_1960 = int(p["родена_година"]) < 1960
        group = int(p["нкпд"][0])

        def in_contract(d: date) -> bool:
            return d >= start and (end is None or d <= end)

        # Every working day of an absence, with its kind; sick sheets give the employer its days.
        kind: dict[date, str] = {}
        sheets = []
        for a in absences:
            if a["код"] != code:
                continue
            frm, to = parse_date(a["от"]), parse_date(a["до"])
            days, d = [], frm
            while d <= to:
                if d.weekday() < 5 and d not in HOLIDAYS:
                    days.append(d)
                d += timedelta(days=1)
            if a["вид"] == "болничен":
                cont = a["продължение"].lower() == "да"
                for i, d in enumerate(days):
                    kind[d] = "sick_employer" if (not cont and i < SICK_DAYS) else "sick_noi"
                if not cont:
                    sheets.append((frm, days[:SICK_DAYS]))
            else:
                for d in days:
                    kind[d] = a["вид"]

        def earned(y: int, m: int) -> tuple[Decimal, int, int]:
            """НСОРЗ, чл. 17: base and seniority for the worked days of a month."""
            wd = working_days(y, m)
            w = [d for d in wd if in_contract(d) and d not in kind]
            share = D(len(w)) / len(wd)
            return r2(salary * share) + r2(salary * pct / 100 * share), len(w), len(wd)

        agreed = salary * (100 + pct) / 100  # НСОРЗ, чл. 20: основно + с постоянен характер
        first_month = max(start, date(2026, 1, 1)).replace(day=1)

        for y, m in months:
            wd = working_days(y, m)
            cdays = [d for d in wd if in_contract(d)]
            if not cdays:
                continue
            n = len(wd)
            worked = [d for d in cdays if d not in kind]
            leave = [d for d in cdays if kind.get(d) == "платен_отпуск"]
            count = lambda k: sum(1 for d in cdays if kind.get(d) == k)

            base = r2(salary * len(worked) / n)
            sen = r2(salary * pct / 100 * len(worked) / n)

            # Paid leave, КТ, чл. 177; НСОРЗ, чл. 18-19.
            leave_pay = D(0)
            if leave:
                daily = None
                yy, mm = y, m
                while True:
                    mm -= 1
                    if mm == 0:
                        yy, mm = yy - 1, 12
                    if date(yy, mm, 1) < first_month:
                        break
                    e, w, wdn = earned(yy, mm)
                    if w >= 10:
                        daily = e / w * wdn / n  # чл. 18, ал. 1 и 2
                        break
                if daily is None:
                    daily = agreed * 12 / year_working_days(y)  # чл. 18, ал. 1, изр. второ
                if hours == 8:
                    daily = max(daily, MIN_WAGE / n)  # чл. 19, ал. 2
                leave_pay = r2(daily * len(leave))

            # Sick pay by the employer, КСО, чл. 40, ал. 5.
            sick_pay = D(0)
            for frm, edays in sheets:
                k = sum(1 for d in edays if d in cdays)
                if not k:
                    continue
                e, w, wdn = earned(frm.year, frm.month)
                daily = max(e / w if w else D(0), agreed / wdn)
                sick_pay += r2(daily * SICK_PCT / 100 * k)

            gross = base + sen + leave_pay
            insured_days = len(worked) + len(leave)
            min_income = r2(MIN_INCOME_ROW[row][group - 1] * hours / 8 * insured_days / n) if insured_days else D(0)
            insurable = min(max(gross, min_income) + sick_pay, MAX_INCOME)

            pension = PENSION_BEFORE_1960 if before_1960 else PENSION_AFTER_1959
            side = lambda i: pension[i] + ILLNESS[i] + UNEMPLOYMENT[i]
            pc = lambda base_, rate: r2(base_ * rate / 100)
            upf = (lambda i: D(0)) if before_1960 else (lambda i: pc(insurable, UPF[i]))
            half_min = lambda days: r2(MIN_SELF * D("0.5") * days / n)
            full_health = HEALTH[0] + HEALTH[1]

            employee = pc(insurable, side(1)) + upf(1) + pc(insurable, HEALTH[1])
            employee += pc(half_min(count("неплатен_по_желание")), full_health)
            employer = pc(insurable, side(0)) + pc(insurable, TZPB[kid]) + upf(0) + pc(insurable, HEALTH[0])
            employer += pc(r2(MIN_SELF * count("sick_noi") / n), HEALTH[0])  # ЗЗО, чл. 40, ал. 1, т. 5
            employer += pc(half_min(count("неплатен_работодател")), full_health)

            tax_base = max(gross - employee, D(0))  # ЗДДФЛ, чл. 42, ал. 2
            taxed = tax_base
            dcl = decl.get(code)
            # § 3, ал. 5: from the month of the declaration on.
            if dcl and parse_date(dcl["декларация_от"]) <= last_day(y, m):
                amount = CHILD[min(int(dcl["деца"]), 3)] + CHILD_DISABLED * int(dcl["деца_с_увреждане"] or "0")
                taxed = tax_base - min(amount, tax_base)
            tax = pc(taxed, TAX)
            net = gross + sick_pay - employee - tax

            out.append([f"{y}-{m:02d}", code, gross, employee, employer, tax_base, tax, net])

    out.sort(key=lambda x: (x[0], x[1]))
    with (dir_ / "rezultati.csv").open("w", encoding="utf-8", newline="") as f:
        f.write("месец;код;брутно;осигуровки_служител;осигуровки_работодател;данъчна_основа;данък;нетно\n")
        for r in out:
            f.write(";".join([r[0], r[1]] + [f"{v:.2f}".replace(".", ",") for v in r[2:]]) + "\n")
    print(f"{len(out)} реда в {dir_ / 'rezultati.csv'}")


def last_day(y: int, m: int) -> date:
    return (date(y + (m == 12), m % 12 + 1, 1)) - timedelta(days=1)


if __name__ == "__main__":
    main(Path(sys.argv[1]), [(2026, 1), (2026, 2), (2026, 3)])
