"""What the law has the shop withhold from an employee: social security (section 33) and income tax.

Pure arithmetic, no database. The rates come from ``payroll_rule_sets``.

Tax follows Revenue Department Order Por. 96/2543 (https://www.rd.go.th/3558.html) and its worked examples:

- Regular pay x the number of pays of the year is a year's income. Its tax / the number of pays is withheld
  each time, cut to the satang.
- Special pay (overtime, bonus) is counted once: what it adds to the year's tax is withheld whole, with the
  special pay of earlier months counted together.
- The last pay of the year, or of someone who leaves, settles it: the tax on what was really paid this year
  less what was withheld. Too much withheld is never paid back here; the employee claims it.
"""
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal

ZERO = Decimal("0.00")
CENT = Decimal("0.01")
HOURS_A_DAY = 8
MONTH_DAYS = 30
# What each allowance is worth is in the rule set, under the same name.
PER_PERSON = {"spouse": "spouse", "children": "child", "children_double": "child_double", "parents": "parent",
              "disabled": "disabled"}


@dataclass(frozen=True)
class Before:
    """What the person was paid earlier in the tax year."""

    income: Decimal = ZERO
    special: Decimal = ZERO
    sso: Decimal = ZERO
    tax: Decimal = ZERO
    tax_special: Decimal = ZERO


def _d(value) -> Decimal:
    return Decimal(str(value))


def _money(value: Decimal) -> Decimal:
    return value.quantize(CENT, ROUND_HALF_UP)


def hourly_rate(pay_basis: str, rate: Decimal) -> Decimal:
    """Labour Protection Act s.68: a monthly wage / 30 / the hours of a day. Not rounded."""
    return rate / HOURS_A_DAY if pay_basis == "DAILY" else rate / (MONTH_DAYS * HOURS_A_DAY)


def overtime_pay(pay_basis: str, rate: Decimal, multiplier, hours) -> Decimal:
    return _money(hourly_rate(pay_basis, rate) * _d(multiplier) * _d(hours))


def social_security(rules: dict, wage: Decimal) -> tuple[Decimal, Decimal]:
    """(the wage it is worked out on, one side's contribution). 50 satang and more make a baht."""
    if wage <= 0:
        return ZERO, ZERO
    base = min(max(wage, _d(rules["min_base"])), _d(rules["max_base"]))
    return base, (base * _d(rules["rate"]) / 100).quantize(Decimal(1), ROUND_HALF_UP).quantize(CENT)


def allowances(rules: dict, claimed: dict) -> Decimal:
    """The personal allowance and what the employee told the shop (form L.Y.01)."""
    total = _d(rules["personal"]) + _d(claimed.get("other_amount") or 0)
    return total + sum(_d(rules[price]) * int(claimed.get(name) or 0) for name, price in PER_PERSON.items())


def year_tax(rules: dict, income: Decimal, less: Decimal) -> dict:
    """The tax of a year with this income, and how it was worked out. ``less``: allowances and social security."""
    expenses = min(_money(income * _d(rules["expense_percent"]) / 100), _d(rules["expense_max"]))
    net = max(income - expenses - less, ZERO)
    tax, brackets = ZERO, rules["brackets"]
    for index, step in enumerate(brackets):
        top = _d(brackets[index + 1]["over"]) if index + 1 < len(brackets) else net
        tax += max(min(net, top) - _d(step["over"]), ZERO) * _d(step["percent"]) / 100
    return {"income": income, "expenses": expenses, "less": less, "net": net, "tax": _money(tax)}


def pays_of_year(start: date, period_month: date, pay_day: date) -> int:
    """How often someone is paid in the tax year of ``pay_day``: every month from the first one on.

    Income belongs to the year it is paid in. When a month is paid in the next one, so was the first.
    """
    def index(day: date) -> int:
        return day.year * 12 + day.month - 1

    first = index(start) + max(index(pay_day) - index(period_month), 0)
    return 12 - max(first - pay_day.year * 12, 0)


def withhold(rules: dict, *, regular: Decimal, special: Decimal, sso: Decimal, claimed: dict, pays: int,
             settle: bool, before: Before) -> dict:
    """The tax of one pay, with the working."""
    granted = allowances(rules, claimed)
    if settle:
        sso_year = before.sso + sso
        year = year_tax(rules, before.income + regular + special, granted + sso_year)
        tax_regular, tax_special = max(year["tax"] - before.tax, ZERO), ZERO
    else:
        sso_year = sso * pays
        year = year_tax(rules, regular * pays, granted + sso_year)
        tax_regular, tax_special = (year["tax"] / pays).quantize(CENT, ROUND_DOWN), ZERO
        if special:
            with_special = year_tax(rules, regular * pays + before.special + special, granted + sso_year)
            tax_special = max(with_special["tax"] - year["tax"] - before.tax_special, ZERO)
    return {"settle": settle, "pays": pays, "allowances": granted, "sso_year": sso_year, "year": year,
            "tax_regular": tax_regular, "tax_special": tax_special,
            "tax": tax_regular + tax_special}
