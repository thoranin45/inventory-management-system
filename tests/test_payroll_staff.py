"""Paying employees: social security, tax, overtime and other extras, the rates and who checked them, the ledger."""
from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select, text

from app.models import AuditLog, GlPosting, PayrollRuleSet
from app.services import payroll_pdf
from tests.test_general_ledger import empty_ledger  # noqa: F401
from tests.test_payroll import DECEMBER, PAY, _act, _add, _by_account, _draft, _ok, _profit, _put, _refused, ledger, register  # noqa: F401

NOVEMBER = "2026-11-01"
STAFF = {"kind": "EMPLOYEE", "first_name": "นก", "last_name": "ขยัน", "position": "พนักงานขาย"}


@pytest.fixture(autouse=True)
def rates(db_session):
    """The rates of the migration, checked; put back afterwards."""
    columns = PayrollRuleSet.__table__.columns
    kept = [dict(row._mapping) for row in db_session.execute(select(*columns))]
    db_session.execute(text("UPDATE payroll_rule_sets SET checked_by_name = 'นักบัญชี', checked_at = now()"))
    db_session.commit()
    yield
    db_session.rollback()
    db_session.execute(text("DELETE FROM payroll_rule_sets"))
    db_session.execute(PayrollRuleSet.__table__.insert(), kept)
    db_session.commit()


@pytest.fixture
def staff(client, admin_headers):
    return _add(client, admin_headers, **STAFF, amount="35000.00")


def _edit(client, headers, run, code=200, planned=None, **lines):
    """``lines``: days and extras of the only person."""
    body = {"items": [{"employee_id": run["items"][0]["employee_id"], **lines}],
            **({"planned_pay_date": planned} if planned else {})}
    response = client.put(f"{PAY}/runs/{run['id']}", headers=headers, json=body)
    return _ok(response) if code == 200 else _refused(response, code)


def _money(run, *names):
    return tuple(run["items"][0][name] for name in names)


def test_a_month_of_an_employee(client, admin_headers, staff):
    run = _ok(_draft(client, admin_headers, staff, month=NOVEMBER), 201)
    # an old month is planned for today: the last pay of the tax year, so it settles the year
    assert run["planned_pay_date"] == "2026-12-30" and run["items"][0]["working"]["settle"] is True
    run = _edit(client, admin_headers, run, planned="2026-11-30")
    assert _money(run, "gross", "sso_wage", "sso_employee", "sso_employer", "tax", "net") == (
        "35000.00", "17500.00", "875.00", "875.00", "414.58", "33710.42")
    assert (run["net_total"], run["sso_employee_total"], run["tax_total"], run["other_total"], run["entry_total"]) == (
        "33710.42", "875.00", "414.58", "0.00", "35875.00")
    working = run["items"][0]["working"]
    assert (working["tax_regular"], working["sso_year"]) == ("414.58", "10500.00")
    assert (working["pays"], working["year"]["income"], working["year"]["net"], working["year"]["tax"]) == (
        12, "420000.00", "249500.00", "4975.00")


def test_the_last_pay_of_the_year_settles_it(client, admin_headers, staff):
    """December is worked out again when November is confirmed, voided and confirmed again."""
    december = _ok(_draft(client, admin_headers, staff), 201)
    alone = december["items"][0]["tax"]
    november = _edit(client, admin_headers, _ok(_draft(client, admin_headers, staff, month=NOVEMBER), 201),
                     planned="2026-11-30")
    read = lambda: _ok(client.get(f"{PAY}/runs/{december['id']}", headers=admin_headers))["items"][0]  # noqa: E731
    assert alone == "0.00" and read()["working"]["before"]["income"] == "0.00"
    november = _act(client, admin_headers, november, "confirm")
    assert read()["working"]["before"] == {"income": "35000.00", "special": "0.00", "sso": "875.00", "tax": "414.58",
                                           "tax_special": "0.00"}
    # 70,000 in the year is below what is taxed: nothing more is withheld, and what was is not paid back
    assert read()["tax"] == "0.00"
    _act(client, admin_headers, november, "reopen")
    assert read()["working"]["before"]["income"] == "0.00"
    november = _act(client, admin_headers, november, "confirm")
    _act(client, admin_headers, november, "void", reason="ผิด")
    assert read()["working"]["before"]["income"] == "0.00"


def test_daily_pay_with_overtime(client, admin_headers):
    person = _add(client, admin_headers, **STAFF, pay_basis="DAILY", amount="450.00")
    run = _ok(_draft(client, admin_headers, person), 201)
    assert _money(run, "gross", "sso_employee", "net") == ("0.00", "0.00", "0.00")
    overtime = {"kind": "OVERTIME", "hours": "6", "multiplier": "1.5"}
    run = _edit(client, admin_headers, run, days="24", extras=[overtime])
    # overtime is not a wage for social security
    assert _money(run, "base_pay", "gross", "sso_wage", "sso_employee", "tax", "net") == (
        "10800.00", "11306.25", "10800.00", "540.00", "0.00", "10766.25")
    assert run["items"][0]["extras"] == [{"kind": "OVERTIME", "label": None, "hours": "6", "multiplier": "1.5",
                                          "amount": "506.25"}]
    # a raise reaches the draft, with its overtime
    _ok(client.post(f"{PAY}/employees/{person['id']}/rates", headers=admin_headers, json={
        "effective_from": DECEMBER, "pay_basis": "DAILY", "amount": "480.00"}))
    run = _ok(client.get(f"{PAY}/runs/{run['id']}", headers=admin_headers))
    assert _money(run, "days", "base_pay", "gross") == ("24.00", "11520.00", "12060.00")


def test_extras_and_deductions(client, admin_headers, owner_too, staff):
    run = _edit(client, admin_headers, _ok(_draft(client, admin_headers, staff, month=NOVEMBER), 201), planned="2026-11-30")
    run = _edit(client, admin_headers, run, extras=[
        {"kind": "ALLOWANCE", "label": "ค่าตำแหน่ง", "amount": "1000"}, {"kind": "BONUS", "amount": "20000"},
        {"kind": "ADVANCE", "amount": "2000"}, {"kind": "DEDUCTION", "label": "กยศ.", "amount": "500"}])
    # regular 36,000: (432,000 - 100,000 - 70,500 - 150,000) x 5% = 5,575 a year, 464.58 a month; the bonus adds 1,000
    assert _money(run, "gross", "sso_employee", "tax", "other_deductions", "net") == (
        "56000.00", "875.00", "1464.58", "2500.00", "51160.42")
    assert [(line["role"], line["debit"], line["credit"]) for line in run["entry_lines"]] == [
        ("WAGES", "56000.00", "0.00"), ("WAGES_SSO_COST", "875.00", "0.00"), ("SSO_PAYABLE", "0.00", "1750.00"),
        ("WAGES_TAX_PAYABLE", "0.00", "1464.58"), ("STAFF_ADVANCE", "0.00", "2000.00"),
        ("WAGES_DEDUCTED", "0.00", "500.00"), ("BANK_TRANSFER", "0.00", "51160.42")]
    assert "more than the pay" in _edit(client, admin_headers, run, 409, extras=[{"kind": "ADVANCE", "amount": "60000"}])
    for extra in ({"kind": "OVERTIME", "amount": "5"}, {"kind": "OVERTIME", "hours": "2", "multiplier": "1.7"},
                  {"kind": "BONUS"}, {"kind": "BONUS", "amount": "5", "hours": "1"}, {"kind": "BONUS", "amount": "-5"}):
        _edit(client, admin_headers, run, 422, extras=[extra])
    mine = _ok(_draft(client, admin_headers, owner_too), 201)
    assert "owner" in _edit(client, admin_headers, mine, 422, extras=[{"kind": "BONUS", "amount": "5"}])
    assert _money(mine, "sso_employee", "tax", "net", "working") == ("0.00", "0.00", "30000.00", None)


@pytest.fixture
def owner_too(client, admin_headers):
    return _add(client, admin_headers)


def test_what_the_employee_claims_and_who_is_not_insured(client, admin_headers, staff):
    run = _edit(client, admin_headers, _ok(_draft(client, admin_headers, staff, month=NOVEMBER), 201), planned="2026-11-30")
    body = {"spouse": 1, "children": 1, "other_amount": "5000.00"}
    saved = _ok(_put(client, admin_headers, staff, sso_insured=False, tax_allowances=body))
    assert saved["tax_allowances"] == body and saved["sso_insured"] is False
    run = _ok(client.get(f"{PAY}/runs/{run['id']}", headers=admin_headers))
    # 420,000 - 100,000 - 155,000 = 165,000: 750 a year
    assert _money(run, "sso_wage", "sso_employee", "sso_employer", "tax") == ("0.00", "0.00", "0.00", "62.50")
    _refused(_put(client, admin_headers, staff, tax_allowances={"parents": 5}), 422)


def test_nobody_is_paid_with_unchecked_rates(client, admin_headers, db_session, owner_too, staff):
    db_session.execute(text("UPDATE payroll_rule_sets SET checked_by_name = NULL, checked_at = NULL WHERE kind = 'TAX'"))
    db_session.commit()
    run = _ok(_draft(client, admin_headers, staff), 201)
    assert run["rates_unchecked"] is True
    assert "were checked" in _act(client, admin_headers, run, "confirm", 409)
    # the owner's pay needs none of them
    mine = _ok(_draft(client, admin_headers, owner_too), 201)
    assert mine["rates_unchecked"] is False and _act(client, admin_headers, mine, "confirm")["status"] == "CONFIRMED"
    rules = _ok(client.get(f"{PAY}/rules", headers=admin_headers))["items"]
    tax = next(r for r in rules if r["kind"] == "TAX")
    _refused(client.post(f"{PAY}/rules/{tax['id']}/check", headers=admin_headers, json={"checked_by_name": " "}), 422)
    _ok(client.post(f"{PAY}/rules/{tax['id']}/check", headers=admin_headers, json={"checked_by_name": "คุณบัญชี"}))
    assert _act(client, admin_headers, run, "confirm")["status"] == "CONFIRMED"
    db_session.expire_all()
    log = db_session.execute(select(AuditLog.description).where(AuditLog.action == "CHECK_PAYROLL_RATES")
                             .order_by(AuditLog.id.desc())).scalars().first()
    assert log == "TAX from 2026-01: checked by คุณบัญชี"


def test_new_rates_reach_the_drafts_and_need_a_check(client, admin_headers, staff):
    draft = _ok(_draft(client, admin_headers, staff), 201)
    save = lambda month, top, code=200: client.post(f"{PAY}/rules", headers=admin_headers, json={  # noqa: E731
        "kind": "SSO", "effective_from": month, "sso": {"rate": "5", "min_base": "1650", "max_base": top}, "source": "ราชกิจจาฯ"})
    items = _ok(save("2026-12-01", "20000"))["items"]
    new = next(r for r in items if r["effective_from"] == "2026-12-01")
    assert new["checked_at"] is None and new["data"]["max_base"] == "20000"
    after = _ok(client.get(f"{PAY}/runs/{draft['id']}", headers=admin_headers))
    assert after["items"][0]["sso_employee"] == "1000.00" and after["rates_unchecked"] is True
    _refused(save("2026-12-02", "20000"), 422)
    _refused(save("2026-12-01", "1000"), 422)
    _refused(client.post(f"{PAY}/rules", headers=admin_headers, json={"kind": "TAX", "effective_from": "2027-01-01"}), 422)
    _ok(client.delete(f"{PAY}/rules/{new['id']}", headers=admin_headers))
    assert _ok(client.get(f"{PAY}/runs/{draft['id']}", headers=admin_headers))["items"][0]["sso_employee"] == "875.00"
    first = next(r for r in items if r["kind"] == "SSO")
    assert "first rates" in _refused(client.delete(f"{PAY}/rules/{first['id']}", headers=admin_headers), 409)
    _refused(client.delete(f"{PAY}/rules/999999", headers=admin_headers), 404)
    tax = next(r for r in items if r["kind"] == "TAX")["data"]
    steps = {**tax, "brackets": tax["brackets"][1:]}
    _refused(client.post(f"{PAY}/rules", headers=admin_headers,
                         json={"kind": "TAX", "effective_from": "2027-01-01", "tax": steps}), 422)
    assert len(_ok(client.post(f"{PAY}/rules", headers=admin_headers,
                               json={"kind": "TAX", "effective_from": "2027-01-01", "tax": tax}))["items"]) == len(items)


def test_a_payment_in_another_year_is_worked_out_again(client, admin_headers, staff, business_date):
    run = _act(client, admin_headers, _ok(_draft(client, admin_headers, staff), 201), "confirm")
    business_date(date(2027, 1, 5))
    assert "another year" in _act(client, admin_headers, run, "pay", 409, pay_date="2027-01-05")
    run = _act(client, admin_headers, run, "reopen")
    run = _edit(client, admin_headers, run, planned="2027-01-05")
    assert run["items"][0]["working"]["tax_year"] == 2027 and run["items"][0]["tax"] == "414.58"
    run = _act(client, admin_headers, run, "confirm")
    assert _act(client, admin_headers, run, "pay", pay_date="2027-01-05")["status"] == "PAID"
    _refused(client.post(f"{PAY}/runs", headers=admin_headers, json={
        "period_month": "2027-01-01", "planned_pay_date": "2026-12-31", "employee_ids": [staff["id"]]}), 422)


def test_wages_and_what_is_owed_in_the_ledger(client, admin_headers, db_session, ledger, owner_too, staff):  # noqa: F811
    before = Decimal(_profit(client, admin_headers)["period"])
    run = _ok(_draft(client, admin_headers, owner_too, staff), 201)
    run = _act(client, admin_headers, _act(client, admin_headers, run, "confirm"), "pay", method="CASH")
    posting = db_session.execute(select(GlPosting).where(GlPosting.source_type == "PAY_RUN")).scalar_one()
    zero = Decimal("0.00")
    assert posting.status == "POSTED" and _by_account(db_session, posting.journal_entry_id) == {
        "3004": (Decimal("30000.00"), zero), "5201": (Decimal("35000.00"), zero), "5202": (Decimal("875.00"), zero),
        "2114": (zero, Decimal("1750.00")), "1101": (zero, Decimal("64125.00"))}
    assert Decimal(_profit(client, admin_headers)["period"]) == before - Decimal("35875.00")


def test_the_slip_of_an_employee(client, admin_headers, staff, monkeypatch):
    run = _edit(client, admin_headers, _ok(_draft(client, admin_headers, staff, month=NOVEMBER), 201), planned="2026-11-30")
    run = _edit(client, admin_headers, run, extras=[
        {"kind": "OVERTIME", "hours": "7.5", "multiplier": "1.5"}, {"kind": "ADVANCE", "label": "10 พ.ย.", "amount": "2000"}])
    printed, paragraph = [], payroll_pdf._p
    monkeypatch.setattr(payroll_pdf, "_p", lambda words, style: printed.append(words) or paragraph(words, style))
    assert client.get(f"{PAY}/runs/{run['id']}/items/{run['items'][0]['id']}/slip",
                      headers=admin_headers).content.startswith(b"%PDF")
    words = "\n".join(printed)
    assert "ค่าล่วงเวลา 1.5 เท่า x 7.5 ชม." in words and "1,640.63" in words
    assert "หักเงินที่เบิกล่วงหน้า / Advance (10 พ.ย.)" in words and "ภาษีหัก ณ ที่จ่าย" in words
    assert "ยอดสะสมปีภาษี 2569" in words and "not proof of income" not in words
