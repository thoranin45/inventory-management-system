"""Social security and withholding tax against the Revenue Department's own worked examples (Por. 96/2543)."""
import importlib.util
from datetime import date
from decimal import Decimal as D
from pathlib import Path

import pytest

from app.services.payroll_rules import Before, overtime_pay, pays_of_year, social_security, withhold

# The rates every database starts with.
_file = Path(__file__).parents[1] / "alembic/versions/zl1a00000001_payroll_deductions.py"
_spec = importlib.util.spec_from_file_location("payroll_deductions", _file)
seed = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(seed)
SSO, TAX_RULES = seed.SSO_RULES[0][1], seed.TAX_RULES
# Spouse 60,000, two children 60,000, life insurance 90,000 and mortgage interest 100,000 beside the personal 60,000.
FAMILY = {"spouse": 1, "children": 2, "other_amount": "190000"}


def _pay(regular, special="0", *, claimed=FAMILY, pays=12, settle=False, before=Before(), sso="0"):
    return withhold(TAX_RULES, regular=D(regular), special=D(special), sso=D(sso), claimed=claimed, pays=pays,
                    settle=settle, before=before)


def test_example_1_a_monthly_salary():
    month = _pay("70000")
    assert (month["year"]["net"], month["year"]["tax"], month["tax"]) == (D("370000"), D("14500.00"), D("1208.33"))
    december = _pay("70000", settle=True, before=Before(income=D("770000"), tax=D("1208.33") * 11))
    assert december["tax"] == D("1208.37")


def test_example_2_a_raise_in_october():
    assert _pay("100000")["tax"] == D("5166.66")
    before = Before(income=D("830000"), tax=D("1208.33") * 9 + D("5166.66") * 2)
    assert _pay("100000", settle=True, before=before)["tax"] == D("2291.71")


def test_example_3_a_bonus():
    assert _pay("70000", "200000")["tax"] == D("24708.33")


def test_example_4_overtime_in_two_months():
    january = _pay("70000", "13000")
    assert (january["tax_special"], january["tax"]) == (D("1300.00"), D("2508.33"))
    february = _pay("70000", "10400", before=Before(D("83000"), D("13000"), D("0"), D("2508.33"), D("1300.00")))
    assert february["tax"] == D("2248.33")


def test_example_5_someone_who_starts_in_april():
    pays = pays_of_year(date(2026, 4, 9), date(2026, 5, 1), date(2026, 5, 31))
    assert pays == 9 and _pay("50000", claimed={}, pays=pays)["tax"] == D("777.77")
    last = _pay("50000", claimed={}, pays=pays, settle=True, before=Before(income=D("400000"), tax=D("777.77") * 8))
    assert last["tax"] == D("777.84")


def test_the_example_of_the_approved_scope():
    base, sso = social_security(SSO, D("35000"))
    assert (base, sso) == (D("17500.00"), D("875.00"))
    tax = _pay("35000", claimed={}, sso=sso)["tax"]
    assert tax == D("414.58") and D("35000") - sso - tax == D("33710.42")
    settled = _pay("35000", claimed={}, sso=sso, settle=True,
                   before=Before(D("385000"), D("0"), sso * 11, D("414.58") * 11, D("0")))
    assert settled["tax"] == D("414.62") and settled["year"]["tax"] == D("4975.00")


def test_too_much_withheld_is_not_paid_back():
    assert _pay("10000", settle=True, before=Before(income=D("50000"), tax=D("900")))["tax"] == 0


@pytest.mark.parametrize("wage,base,each", [
    ("0", "0", "0"), ("100", "1650", "83"), ("1650", "1650", "83"), ("10800", "10800", "540"), ("9990", "9990", "500"),
    ("9989.80", "9989.80", "499"), ("17500", "17500", "875"), ("90000", "17500", "875")])
def test_social_security_has_a_floor_a_ceiling_and_whole_baht(wage, base, each):
    assert social_security(SSO, D(wage)) == (D(base), D(each))


@pytest.mark.parametrize("income,tax", [
    # net income once the 100,000 of expenses and the personal 60,000 are off
    ("310000", "0"), ("460000", "7500"), ("660000", "27500"), ("910000", "65000"), ("1160000", "115000"),
    ("2160000", "365000"), ("5160000", "1265000"), ("6160000", "1615000")])
def test_every_step_of_the_table(income, tax):
    assert _pay(income, claimed={}, pays=1)["tax"] == D(tax)


def test_overtime_is_worked_out_from_the_hour():
    assert overtime_pay("DAILY", D("450"), "1.5", "6") == D("506.25")
    assert overtime_pay("MONTHLY", D("24000"), "3", "2.5") == D("750.00")


def test_a_month_paid_in_the_next_one_belongs_to_that_year():
    assert pays_of_year(date(2025, 3, 1), date(2026, 12, 1), date(2027, 1, 5)) == 12
    assert pays_of_year(date(2026, 3, 1), date(2026, 3, 1), date(2026, 4, 5)) == 9
    assert pays_of_year(date(2026, 12, 1), date(2026, 12, 1), date(2027, 1, 5)) == 12
