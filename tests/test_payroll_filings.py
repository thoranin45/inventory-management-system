"""Forms for the Revenue Department and the Social Security Office: what is in them, the files, due days, sent in."""
from datetime import date
from io import BytesIO

import pytest
from openpyxl import load_workbook
from sqlalchemy import select, text

from app.models import AuditLog
from app.services import payroll_certificate_pdf
from tests.test_general_ledger import empty_ledger  # noqa: F401
from tests.test_payroll import PAY, _act, _add, _draft, _ok, _put, _refused, register  # noqa: F401
from tests.test_payroll_staff import STAFF, rates  # noqa: F401

TAX_ID = "0105561000001"
HOME = {"house_no": "99/1", "moo": "4", "road": "สุขุมวิท", "subdistrict": "บางนา", "district": "บางนา",
        "province": "กรุงเทพมหานคร", "postal_code": "10260"}
WORKER = {**STAFF, "title": "นางสาว", "national_id": "1101700230708", "address_parts": HOME}


@pytest.fixture(autouse=True)
def shop(db_session, register):  # noqa: F811
    """The shop's name, tax ID and address; put back afterwards."""
    kept = db_session.execute(text("SELECT * FROM company_profile")).mappings().all()
    db_session.execute(text("DELETE FROM company_profile"))
    db_session.execute(text(
        "INSERT INTO company_profile (id, legal_name_th, tax_id, branch_code, address_th, vat_registered, vat_rate) "
        "VALUES (1, 'ร้านทดสอบ', :tax_id, '00000', '1 ถนนทดสอบ กรุงเทพมหานคร 10110', false, 7)"), {"tax_id": TAX_ID})
    db_session.commit()
    yield
    db_session.rollback()
    db_session.execute(text("DELETE FROM company_profile"))
    for row in kept:
        names = [name for name, value in row.items() if value is not None]
        db_session.execute(text(f"INSERT INTO company_profile ({', '.join(names)}) VALUES ({', '.join(':' + n for n in names)})"),
                           {name: row[name] for name in names})
    db_session.commit()


@pytest.fixture
def worker(client, admin_headers):
    return _add(client, admin_headers, **WORKER, amount="35000.00")


def _pay(client, headers, person, month, day, extras=()):
    run = _ok(_draft(client, headers, person, month=month), 201)
    run = _ok(client.put(f"{PAY}/runs/{run['id']}", headers=headers, json={
        "planned_pay_date": day, "items": [{"employee_id": person["id"], "extras": list(extras)}]}))
    return _act(client, headers, _act(client, headers, run, "confirm"), "pay", pay_date=day)


def _year(client, headers, year=2026):
    rows = _ok(client.get(f"{PAY}/filings", headers=headers, params={"year": year}))["items"]
    return {(row["form"], row["period"][:7]): row for row in rows}


def _send(client, headers, row, code=200, **changes):
    response = client.post(f"{PAY}/filings", headers=headers, json={
        "form": row["form"], "period": row["period"], "employee_id": row["employee_id"], "submitted_on": "2026-12-30",
        "expected_total": row["amount_total"], **changes})
    return _ok(response) if code == 200 else _refused(response, code)


def _bell(client, headers):
    items = _ok(client.get("/api/v1/attention/bell", headers=headers))["items"]
    return next((item["count"] for item in items if item["code"] == "PAYROLL_FORMS"), 0)


def test_what_is_in_each_form(client, admin_headers, worker):
    owner = _add(client, admin_headers)
    _pay(client, admin_headers, worker, "2026-10-01", "2026-10-30")
    bonus = [{"kind": "BONUS", "amount": "20000"}]
    _pay(client, admin_headers, worker, "2026-11-01", "2026-12-01", bonus)  # November's wage, paid in December
    _act(client, admin_headers, _act(client, admin_headers, _ok(_draft(client, admin_headers, owner), 201), "confirm"), "pay")
    rows = _year(client, admin_headers)
    # tax goes by the day it was paid, social security by the month worked; the owner is in none
    assert list(rows) == [("PND1", "2026-10"), ("SSO", "2026-10"), ("SSO", "2026-11"), ("PND1", "2026-12"),
                          ("PND1A", "2026-01"), ("CERT", "2026-01")]
    october, december, november = rows["PND1", "2026-10"], rows["PND1", "2026-12"], rows["SSO", "2026-11"]
    assert (october["income_total"], october["amount_total"], october["due_on"]) == ("35000.00", "414.58", "2026-11-09")
    assert december["income_total"] == "55000.00" and december["state"] == "RUNNING"
    # the wage without the bonus, both sides' money, due after the month it was withheld in
    assert (november["income_total"], november["amount_total"], november["due_on"]) == ("35000.00", "1750.00", "2027-01-15")
    for form, due in (("PND1A", "2027-03-01"), ("CERT", "2027-02-15")):  # 28 February 2027 is a Sunday
        row = rows[form, "2026-01"]
        assert (row["income_total"], row["due_on"], row["state"], row["headcount"]) == ("90000.00", due, "RUNNING", 1)
        assert len(row["lines"]) == 1 and row["lines"][0]["sso_employee"] == "1750.00"
    assert _year(client, admin_headers, 2025) == {}


def test_the_text_file_for_the_revenue_department(client, admin_headers, worker):
    _pay(client, admin_headers, worker, "2026-10-01", "2026-10-30")
    response = client.get(f"{PAY}/filings/PND1/2026-10-01/file", headers=admin_headers)
    assert response.status_code == 200 and f"PND1_{TAX_ID}_000000_2569_10_00_00.txt" in response.headers["content-disposition"]
    head, line, end = response.content.decode("utf-8").split("\r\n")
    assert head == (f"H|0000|{TAX_ID}|000000|1|PND1|{TAX_ID}|000000|สำนักงานใหญ่|0|10|2569||00|1|35000.00|414.58|0.00|"
                    f"414.58|0.00|{TAX_ID}|2")
    assert line == ("D|1|000000|1101700230708|0000000000|นางสาว|นก|ขยัน|30102569|0.00|35000.00|414.58|1|1|||||99-1|4||"
                    "สุขุมวิท|บางนา|บางนา|กรุงเทพมหานคร|10260")
    assert end == "" and len(head.split("|")) == 22 and len(line.split("|")) == 26
    response = client.get(f"{PAY}/filings/PND1A/2026-01-01/file", headers=admin_headers)
    assert f"PND1A_{TAX_ID}_000000_2569_00_00_00.txt" in response.headers["content-disposition"]
    assert "|PND1A|" in response.text and "|31122569|" in response.text


def test_the_sheet_for_the_social_security_office(client, admin_headers, worker):
    _pay(client, admin_headers, worker, "2026-10-01", "2026-10-30")
    response = client.get(f"{PAY}/filings/SSO/2026-10-01/file", headers=admin_headers)
    book = load_workbook(BytesIO(response.content))
    assert book.sheetnames == ["000000"]
    rows = list(book.active.iter_rows(values_only=True))
    assert rows[0] == ("เลขประจำตัวประชาชน", "คำนำหน้าชื่อ", "ชื่อผู้ประกันตน", "นามสกุลผู้ประกันตน", "ค่าจ้าง", "จำนวนเงินสมทบ")
    assert rows[1:] == [("1101700230708", "นางสาว", "นก", "ขยัน", 35000, 875)]


def test_what_is_missing_stops_the_file(client, admin_headers, db_session, worker):
    _pay(client, admin_headers, worker, "2026-10-01", "2026-10-30")
    _ok(_put(client, admin_headers, worker, national_id=None, address_parts={"line": "ข้างวัด"}))
    db_session.execute(text("UPDATE company_profile SET tax_id = NULL"))
    db_session.commit()
    rows = _year(client, admin_headers)
    codes = lambda form, month: [p["code"] for p in rows[form, month]["problems"]]  # noqa: E731
    assert codes("PND1", "2026-10") == ["SHOP_TAX_ID", "NATIONAL_ID"] and codes("SSO", "2026-10") == ["NATIONAL_ID"]
    assert codes("PND1A", "2026-01") == ["SHOP_TAX_ID", "NATIONAL_ID", "ADDRESS"]
    assert codes("CERT", "2026-01") == ["SHOP_TAX_ID", "NATIONAL_ID"]
    for path in ("filings/PND1/2026-10-01/file", "filings/SSO/2026-10-01/file", f"certificates/2026/{worker['id']}"):
        assert "NATIONAL_ID" in _refused(client.get(f"{PAY}/{path}", headers=admin_headers), 409)
    _refused(client.get(f"{PAY}/filings/PND1/2026-09-01/file", headers=admin_headers), 404)
    _refused(client.get(f"{PAY}/filings/PND1/2026-10-02/file", headers=admin_headers), 422)
    _refused(client.get(f"{PAY}/filings/PND1A/2026-10-01/file", headers=admin_headers), 422)


def test_sent_in_and_changed_afterwards(client, admin_headers, db_session, worker):
    run = _pay(client, admin_headers, worker, "2026-10-01", "2026-10-30")
    row = _year(client, admin_headers)["PND1", "2026-10"]
    assert row["state"] == "LATE" and _bell(client, admin_headers) == 2  # and social security
    assert "total has changed" in _send(client, admin_headers, row, 409, expected_total="1.00")
    _send(client, admin_headers, row, 422, submitted_on="2026-12-31")
    _send(client, admin_headers, row, 422, employee_id=worker["id"])
    _send(client, admin_headers, row, reference="RD-1")
    row = _year(client, admin_headers)["PND1", "2026-10"]
    assert row["state"] == "SENT" and row["filing"]["reference"] == "RD-1" and _bell(client, admin_headers) == 1
    assert "isn't over" in _send(client, admin_headers, _year(client, admin_headers)["PND1A", "2026-01"], 409)
    # voided after it was sent in: it says so, and can't be hidden
    _act(client, admin_headers, run, "void", reason="ผิดคน")
    rows = _year(client, admin_headers)
    assert list(rows) == [("PND1", "2026-10")]
    assert rows["PND1", "2026-10"]["state"] == "CHANGED" and rows["PND1", "2026-10"]["filing"]["amount_total"] == "414.58"
    assert _bell(client, admin_headers) == 1
    # paid again with a bonus: sent in again with the new total
    _pay(client, admin_headers, worker, "2026-10-01", "2026-10-30", [{"kind": "BONUS", "amount": "1000"}])
    row = _year(client, admin_headers)["PND1", "2026-10"]
    assert row["state"] == "CHANGED"
    _send(client, admin_headers, row)
    row = _year(client, admin_headers)["PND1", "2026-10"]
    assert row["state"] == "SENT" and row["filing"]["income_total"] == "36000.00"
    _ok(client.delete(f"{PAY}/filings/{row['filing']['id']}", headers=admin_headers))
    assert _year(client, admin_headers)["PND1", "2026-10"]["state"] == "LATE"
    _refused(client.delete(f"{PAY}/filings/{row['filing']['id']}", headers=admin_headers), 404)
    db_session.expire_all()
    logs = db_session.execute(select(AuditLog.action, AuditLog.description).where(AuditLog.table_name == "payroll_filings")
                              .order_by(AuditLog.id.desc()).limit(2)).all()
    assert [tuple(log) for log in logs] == [
        ("UNDO_PAYROLL_FORM", "PND1 2026-10: no longer marked as sent in"),
        ("SUBMIT_PAYROLL_FORM", "PND1 2026-10: sent in on 2026-12-30")]


def test_the_bell_a_week_before_and_only_for_who_may_see_pay(client, admin_headers, admin_user, db_session, worker,
                                                             business_date):
    _pay(client, admin_headers, worker, "2026-12-01", "2026-12-30")
    assert _bell(client, admin_headers) == 0  # the month isn't over
    business_date(date(2027, 1, 1))
    assert _bell(client, admin_headers) == 1  # PND 1 on the 7th
    business_date(date(2027, 1, 8))
    assert _bell(client, admin_headers) == 2  # late, and social security on the 15th
    admin_user.can_see_pay = False
    db_session.commit()
    assert _bell(client, admin_headers) == 0
    for path in ("filings?year=2026", "filings/PND1/2026-12-01/file", f"certificates/2026/{worker['id']}"):
        _refused(client.get(f"{PAY}/{path}", headers=admin_headers), 403)


def test_the_certificate(client, admin_headers, worker, business_date, monkeypatch):
    _pay(client, admin_headers, worker, "2026-10-01", "2026-10-30")
    drawn = []
    real = payroll_certificate_pdf.render_certificate
    monkeypatch.setattr(payroll_certificate_pdf, "render_certificate", lambda **k: drawn.append(k) or real(**k))
    path = f"{PAY}/certificates/2026/{worker['id']}"
    response = client.get(path, headers=admin_headers)
    assert response.content.startswith(b"%PDF") and response.headers["cache-control"] == "no-store"
    assert (str(drawn[0]["income"]), str(drawn[0]["tax"]), str(drawn[0]["sso"]), drawn[0]["draft"]) == (
        "35000.00", "414.58", "875.00", True)
    assert drawn[0]["number"] == f"2569/{worker['employee_code']}" and "99/1" in drawn[0]["person"]["address"]
    # someone who left gets it within a month
    _ok(_put(client, admin_headers, worker, end_date="2026-11-30"))
    client.get(path, headers=admin_headers)
    row = _year(client, admin_headers)["CERT", "2026-01"]
    assert drawn[1]["draft"] is False and row["due_on"] == "2026-12-30" and row["state"] == "READY"
    _send(client, admin_headers, row)
    assert _year(client, admin_headers)["CERT", "2026-01"]["state"] == "SENT"
    _refused(client.get(f"{PAY}/certificates/2025/{worker['id']}", headers=admin_headers), 404)
