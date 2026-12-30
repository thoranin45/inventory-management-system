"""Employees and pay runs: the register, rates by month, one pay run from draft to void, the ledger, who may see it."""
import threading
from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select, text

from app.core.security import hash_password
from app.models import AuditLog, Employee, EmployeePayRate, GlAccount, GlPosting, JournalLine, PayRun, User
from app.services import gl_document_posting, pay_run_service, payroll_pdf
from tests.conftest import TestingSessionLocal
from tests.test_general_ledger import empty_ledger  # noqa: F401
from tests.test_gl_document_posting import _fiscal_year, _settings

PAY = "/api/v1/payroll"
GL = "/api/v1/gl"
TODAY = date(2026, 12, 30)
PASSWORD = "AdminTest123!"
OWNER = {"kind": "OWNER", "first_name": "สมชาย", "last_name": "ใจดี", "position": "เจ้าของร้าน", "start_date": "2026-01-01",
         "pay_basis": "MONTHLY", "amount": "30000.00", "bank_name": "กสิกรไทย", "bank_account_no": "123-4-56789-0"}
DECEMBER = "2026-12-01"


@pytest.fixture(autouse=True)
def register(db_session, admin_user, business_date):
    """An empty register, an admin who may see pay, and 30 December 2026."""
    db_session.execute(text("TRUNCATE pay_run_items, pay_runs, employee_pay_rates, employees RESTART IDENTITY"))
    db_session.execute(text("UPDATE users SET can_see_pay = false"))
    db_session.commit()
    admin_user.can_see_pay = True
    db_session.commit()
    business_date(TODAY)
    yield
    db_session.rollback()
    db_session.execute(text("TRUNCATE pay_run_items, pay_runs, employee_pay_rates, employees"))
    db_session.commit()


def _ok(response, code=200):
    assert response.status_code == code, response.text
    return response.json()["data"]


def _refused(response, code):
    assert response.status_code == code, response.text
    return response.json()["message"]


def _add(client, headers, **changes):
    return _ok(client.post(f"{PAY}/employees", headers=headers, json={**OWNER, **changes}), 201)


def _put(client, headers, person, **changes):
    fields = ("kind", "title", "first_name", "last_name", "nickname", "national_id", "position", "start_date", "end_date",
              "phone", "address", "bank_name", "bank_account_no", "user_id", "notes")
    return client.put(f"{PAY}/employees/{person['id']}", headers=headers,
                      json={**{name: person[name] for name in fields}, **changes})


def _draft(client, headers, *people, month=DECEMBER):
    return client.post(f"{PAY}/runs", headers=headers,
                       json={"period_month": month, "employee_ids": [person["id"] for person in people]})


def _act(client, headers, run, action, code=200, **body):
    if action in ("confirm", "pay"):
        body.setdefault("expected_net_total", run["net_total"])
    if action == "pay":
        body = {"pay_date": TODAY.isoformat(), "method": "TRANSFER", **body}
    response = client.post(f"{PAY}/runs/{run['id']}/{action}", headers=headers, json=body or None)
    return _ok(response) if code == 200 else _refused(response, code)


def _paid(client, headers, person, month=DECEMBER, **body):
    run = _ok(_draft(client, headers, person, month=month), 201)
    return _act(client, headers, _act(client, headers, run, "confirm"), "pay", **body)


@pytest.fixture
def owner(client, admin_headers):
    return _add(client, admin_headers)


@pytest.fixture
def ledger(client, admin_headers):
    _ok(client.post(f"{GL}/accounts/template", headers=admin_headers, json={"template": "thai_sme"}), 201)
    _fiscal_year(client, admin_headers, TODAY.year)
    _ok(client.post(f"{GL}/posting-setup/default-rules", headers=admin_headers))
    _ok(_settings(client, admin_headers, True, date(2026, 12, 1)))


def _by_account(db, entry_id):
    rows = db.execute(select(GlAccount.code, JournalLine.debit, JournalLine.credit).join(
        GlAccount, GlAccount.id == JournalLine.account_id).where(JournalLine.journal_entry_id == entry_id)).all()
    return {code: (debit, credit) for code, debit, credit in rows}


# ================================================================ who may see pay


def _admin(client, db, **extra):
    user = User(username=f"pay_{uuid4().hex[:10]}", password_hash=hash_password(PASSWORD), role="ADMIN", **extra)
    db.add(user)
    db.commit()
    token = _login(client, user)
    return user, {"Authorization": f"Bearer {token}"}


def _login(client, user):
    response = client.post("/api/v1/auth/login", json={"username": user.username, "password": PASSWORD})
    assert response.status_code == 200, response.text
    return response.json()["access_token"]


def test_an_admin_without_the_right_reaches_nothing(client, admin_headers, admin_user, db_session, owner):
    run = _paid(client, admin_headers, owner)
    _, other = _admin(client, db_session)
    for path in ("employees", f"employees/{owner['id']}", "runs", f"runs/{run['id']}",
                 f"runs/{run['id']}/items/{run['items'][0]['id']}/slip", f"candidates?period_month={DECEMBER}"):
        assert client.get(f"{PAY}/{path}", headers=other).status_code == 403, path
    assert client.post(f"{PAY}/employees", headers=other, json=OWNER).status_code == 403
    assert _ok(client.get(f"{PAY}/access", headers=other)) == {
        "can_see_pay": False, "can_claim": False, "holders": [admin_user.username]}
    assert "already" in _refused(client.post(f"{PAY}/access/claim", headers=other), 409)
    assert client.get("/api/v1/auth/me", headers=other).json()["can_see_pay"] is False
    assert client.get("/api/v1/auth/me", headers=admin_headers).json()["can_see_pay"] is True


def test_the_first_admin_takes_the_right_and_only_a_holder_gives_it(client, admin_headers, admin_user, db_session):
    other, other_headers = _admin(client, db_session)
    admin_user.can_see_pay = False
    db_session.commit()
    assert _ok(client.get(f"{PAY}/access", headers=admin_headers))["can_claim"] is True
    assert _ok(client.post(f"{PAY}/access/claim", headers=admin_headers))["can_see_pay"] is True
    assert _ok(client.post(f"{PAY}/access/claim", headers=admin_headers))["can_see_pay"] is True  # again: no change
    # the holder can't be worked around
    for method, path, body in (("patch", "", {"is_active": False}), ("patch", "", {"role": "WAREHOUSE"}),
                               ("patch", "", {"can_see_pay": False}),
                               ("post", "/reset-password", {"new_password": "another-pass-42"})):
        response = getattr(client, method)(f"/api/v1/users/{admin_user.id}{path}", headers=other_headers, json=body)
        assert response.status_code == 403, (path, body, response.text)
    third, _ = _admin(client, db_session)
    assert client.patch(f"/api/v1/users/{third.id}", headers=other_headers, json={"can_see_pay": True}).status_code == 403
    # given: works at once, without a new sign-in
    given = _ok(client.patch(f"/api/v1/users/{other.id}", headers=admin_headers, json={"can_see_pay": True}))
    assert given["can_see_pay"] is True and client.get(f"{PAY}/employees", headers=other_headers).status_code == 200
    # someone who is no longer an admin loses it
    changed = _ok(client.patch(f"/api/v1/users/{other.id}", headers=admin_headers, json={"role": "WAREHOUSE"}))
    assert changed["can_see_pay"] is False
    assert "Only an admin" in _refused(client.patch(f"/api/v1/users/{other.id}", headers=admin_headers,
                                                    json={"can_see_pay": True}), 409)


# ================================================================ the register


def test_register_a_person_and_correct_them(client, admin_headers, db_session, admin_user):
    person = _add(client, admin_headers, title="นาย", nickname=" ",
                  user_id=admin_user.id)
    assert person["employee_code"].startswith("EMP-2026-")
    assert (person["full_name"], person["nickname"], person["username"]) == ("นายสมชาย ใจดี", None, admin_user.username)
    assert person["current_rate"]["amount"] == "30000.00" and person["rates"][0]["effective_from"] == "2026-01-01"
    changed = _ok(_put(client, admin_headers, person, position="ผู้จัดการ"))
    assert changed["position"] == "ผู้จัดการ"
    assert [p["id"] for p in _ok(client.get(f"{PAY}/employees", headers=admin_headers))["items"]] == [person["id"]]
    assert _ok(client.delete(f"{PAY}/employees/{person['id']}", headers=admin_headers))["deleted"] is True
    _refused(client.get(f"{PAY}/employees/{person['id']}", headers=admin_headers), 404)


def test_what_the_register_refuses(client, admin_headers, admin_user, owner):
    def add(code, **changes):
        return _refused(client.post(f"{PAY}/employees", headers=admin_headers, json={**OWNER, **changes}), code)

    assert "one owner" in add(409)
    add(422, kind="EMPLOYEE", national_id="1234567890123")
    add(422, kind="EMPLOYEE", end_date="2025-12-31")
    add(422, kind="EMPLOYEE", amount="0")
    add(422, kind="EMPLOYEE", user_id=999_999_999)
    staff = {"kind": "EMPLOYEE", "national_id": "1101700230708", "user_id": admin_user.id}
    _add(client, admin_headers, **staff)
    assert "ID number" in add(409, **{**staff, "user_id": None})
    assert "linked" in add(409, **{**staff, "national_id": None})
    assert "rate for the month" in _refused(_put(client, admin_headers, owner, start_date="2025-12-01"), 409)


def test_a_raise_leaves_earlier_slips_alone(client, admin_headers, owner):
    november = _paid(client, admin_headers, owner, month="2026-11-01")
    rates = f"{PAY}/employees/{owner['id']}/rates"
    raised = _ok(client.post(rates, headers=admin_headers, json={
        "effective_from": DECEMBER, "pay_basis": "MONTHLY", "amount": "35000.00"}))
    assert raised["current_rate"]["amount"] == "35000.00"
    assert [(r["amount"], r["can_correct"]) for r in raised["rates"]] == [("35000.00", True), ("30000.00", False)]
    assert _paid(client, admin_headers, owner)["net_total"] == "35000.00"
    assert _ok(client.get(f"{PAY}/runs/{november['id']}", headers=admin_headers))["net_total"] == "30000.00"
    for rate in raised["rates"]:
        _refused(client.delete(f"{rates}/{rate['id']}", headers=admin_headers), 409)
    _refused(client.post(rates, headers=admin_headers, json={
        "effective_from": DECEMBER, "pay_basis": "MONTHLY", "amount": "1.00"}), 409)
    _refused(client.post(rates, headers=admin_headers, json={
        "effective_from": "2026-12-15", "pay_basis": "MONTHLY", "amount": "1.00"}), 422)
    later = _ok(client.post(rates, headers=admin_headers, json={
        "effective_from": "2027-02-01", "pay_basis": "MONTHLY", "amount": "40000.00"}))
    assert later["current_rate"]["amount"] == "35000.00"  # not yet
    assert len(_ok(client.delete(f"{rates}/{later['rates'][0]['id']}", headers=admin_headers))["rates"]) == 2
    _refused(client.delete(f"{rates}/999999", headers=admin_headers), 404)


def test_a_wrong_rate_is_corrected_after_the_void(client, admin_headers, owner):
    wrong = _paid(client, admin_headers, owner)
    rate = {"effective_from": "2026-01-01", "pay_basis": "MONTHLY", "amount": "31000.00"}
    rates = f"{PAY}/employees/{owner['id']}/rates"
    _refused(client.post(rates, headers=admin_headers, json=rate), 409)
    _act(client, admin_headers, wrong, "void", reason="ยอดผิด")
    _ok(client.post(rates, headers=admin_headers, json=rate))
    assert _paid(client, admin_headers, owner)["net_total"] == "31000.00"
    assert _ok(client.get(f"{PAY}/runs/{wrong['id']}", headers=admin_headers))["items"][0]["gross"] == "30000.00"


# ================================================================ a pay run


def test_a_run_from_draft_to_paid(client, admin_headers, db_session, admin_user, owner):
    who = _ok(client.get(f"{PAY}/candidates?period_month={DECEMBER}", headers=admin_headers))["items"]
    assert [(w["employee_id"], w["amount"], w["problem"]) for w in who] == [(owner["id"], "30000.00", None)]
    run = _ok(_draft(client, admin_headers, owner), 201)
    assert (run["status"], run["run_number"], run["net_total"], run["items"][0]["days"]) == ("DRAFT", None, "30000.00", None)
    assert _ok(client.get(f"{PAY}/candidates?period_month={DECEMBER}", headers=admin_headers))["items"][0][
        "problem"] == "IN_ANOTHER_RUN"
    assert "another pay run" in _refused(_draft(client, admin_headers, owner), 409)
    assert "DRAFT" in _act(client, admin_headers, run, "pay", 409)
    assert "changed" in _act(client, admin_headers, run, "confirm", 409, expected_net_total="29999.00")
    confirmed = _act(client, admin_headers, run, "confirm")
    assert confirmed["run_number"].startswith("PAY-2026-") and confirmed["confirmed_by"] == admin_user.username
    _refused(client.put(f"{PAY}/runs/{run['id']}", headers=admin_headers, json={
        "items": [{"employee_id": owner["id"], "days": "15"}]}), 409)
    _act(client, admin_headers, run, "pay", 422, pay_date="2026-12-31")
    _act(client, admin_headers, run, "pay", 422, pay_date="2026-11-30")
    _act(client, admin_headers, run, "pay", 409, expected_net_total="1.00")
    paid = _act(client, admin_headers, run, "pay", reference="โอน 123")
    assert (paid["status"], paid["pay_date"], paid["reference"]) == ("PAID", "2026-12-30", "โอน 123")
    assert (paid["drawings_total"], paid["wages_total"]) == ("30000.00", "0.00")
    # a second press pays nothing, and nothing about it changes any more
    assert "PAID" in _act(client, admin_headers, run, "pay", 409)
    _act(client, admin_headers, run, "reopen", 409)
    _refused(client.delete(f"{PAY}/runs/{run['id']}", headers=admin_headers), 409)
    assert "Void it first" in _refused(_put(client, admin_headers, owner, kind="EMPLOYEE"), 409)
    _refused(client.delete(f"{PAY}/employees/{owner['id']}", headers=admin_headers), 409)
    _ok(_put(client, admin_headers, owner, last_name="ชื่อใหม่"))
    assert _ok(client.get(f"{PAY}/runs/{run['id']}", headers=admin_headers))["items"][0]["full_name"] == "สมชาย ใจดี"
    listed = client.get(f"{PAY}/runs?status=paid", headers=admin_headers).json()
    assert [(row["id"], row["headcount"]) for row in listed["data"]["items"]] == [(run["id"], 1)]
    assert _ok(client.get(f"{PAY}/employees/{owner['id']}", headers=admin_headers))["payments"][0]["net"] == "30000.00"
    # every admin can read the audit log: it has no amounts
    db_session.expire_all()
    notes = db_session.execute(select(AuditLog.description).where(
        AuditLog.table_name.in_(("pay_runs", "employees")), AuditLog.record_id.in_((run["id"], owner["id"])))).scalars().all()
    assert notes and not any("30000" in note or "30,000" in note for note in notes)


def test_two_people_pressing_pay_pay_once(client, admin_headers, admin_user, owner):
    run = _act(client, admin_headers, _ok(_draft(client, admin_headers, owner), 201), "confirm")
    results, start = [], threading.Barrier(2)

    def press():
        from app.core.exceptions import AppException
        from app.schemas.payroll_schema import PayRunPay
        with TestingSessionLocal() as db:
            user = db.get(User, admin_user.id)
            data = PayRunPay(pay_date=TODAY, method="CASH", expected_net_total="30000.00")
            start.wait()
            try:
                results.append(pay_run_service.pay_run_service(db, run["id"], data, user)["status"])
            except AppException as refused:
                results.append(refused.status_code)

    threads = [threading.Thread(target=press) for _ in range(2)]
    [thread.start() for thread in threads]
    [thread.join(20) for thread in threads]
    assert sorted(results, key=str) == [409, "PAID"]


def test_part_of_a_month_and_days_worked(client, admin_headers, db_session, owner):
    put = lambda run, days: client.put(f"{PAY}/runs/{run['id']}", headers=admin_headers, json={  # noqa: E731
        "items": [{"employee_id": owner["id"], "days": days}], "notes": "หมายเหตุ"})
    run = _ok(_draft(client, admin_headers, owner), 201)
    assert _ok(put(run, "14.5"))["net_total"] == "14500.00"
    _refused(put(run, "30.5"), 422)
    _refused(put(run, "-1"), 422)
    assert _ok(put(run, None))["net_total"] == "30000.00"
    # the draft follows the register: the last day of work is the 10th
    _ok(_put(client, admin_headers, owner, end_date="2026-12-10"))
    left = _ok(client.get(f"{PAY}/runs/{run['id']}", headers=admin_headers))
    assert (left["items"][0]["days"], left["net_total"]) == ("10.00", "10000.00")
    # a daily rate needs the days, and nobody is paid nothing
    _ok(client.post(f"{PAY}/employees/{owner['id']}/rates", headers=admin_headers, json={
        "effective_from": DECEMBER, "pay_basis": "DAILY", "amount": "450.00"}))
    daily = _ok(client.get(f"{PAY}/runs/{run['id']}", headers=admin_headers))
    assert (daily["items"][0]["pay_basis"], daily["net_total"]) == ("DAILY", "0.00")
    assert "paid nothing" in _act(client, admin_headers, daily, "confirm", 409)
    _refused(put(run, None), 422)
    assert _ok(put(run, "8.5"))["net_total"] == "3825.00"
    _refused(client.put(f"{PAY}/runs/{run['id']}", headers=admin_headers, json={
        "items": [{"employee_id": owner["id"] + 1000}]}), 422)
    _ok(_put(client, admin_headers, owner, end_date="2026-11-30"))
    assert "doesn't work" in _act(client, admin_headers, daily, "confirm", 409, expected_net_total="0")


@pytest.mark.parametrize("start,end,month,days", [
    ("2026-12-02", None, "2026-12-01", "30.00"),    # 30 of 31 days: the month has 30
    ("2026-12-16", None, "2026-12-01", "16.00"),
    ("2026-02-02", None, "2026-02-01", "27.00"),
    ("2026-02-01", "2026-02-28", "2026-02-01", None),
])
def test_the_days_of_someone_who_starts_or_leaves(client, admin_headers, start, end, month, days):
    person = _add(client, admin_headers, start_date=start, end_date=end)
    assert _ok(_draft(client, admin_headers, person, month=month), 201)["items"][0]["days"] == days


def test_employees_wait_for_the_deductions(client, admin_headers, owner):
    staff = _add(client, admin_headers, kind="EMPLOYEE", first_name="ก")
    problems = {w["employee_id"]: w["problem"] for w in _ok(client.get(
        f"{PAY}/candidates?period_month={DECEMBER}", headers=admin_headers))["items"]}
    assert problems == {owner["id"]: None, staff["id"]: "STAFF_NOT_READY"}
    assert "can't be paid yet" in _refused(_draft(client, admin_headers, owner, staff), 409)


def test_reopen_and_void_free_the_month(client, admin_headers, owner):
    draft = _ok(_draft(client, admin_headers, owner), 201)
    assert "delete it" in _act(client, admin_headers, draft, "void", 409, reason="x")
    assert _ok(client.delete(f"{PAY}/runs/{draft['id']}", headers=admin_headers))["deleted"] is True
    run = _act(client, admin_headers, _ok(_draft(client, admin_headers, owner), 201), "confirm")
    # confirmed: the register no longer reaches it; reopened: it does again
    _ok(client.post(f"{PAY}/employees/{owner['id']}/rates", headers=admin_headers, json={
        "effective_from": DECEMBER, "pay_basis": "MONTHLY", "amount": "33000.00"}))
    assert _ok(client.get(f"{PAY}/runs/{run['id']}", headers=admin_headers))["net_total"] == "30000.00"
    again = _act(client, admin_headers, run, "reopen")
    assert (again["status"], again["run_number"], again["net_total"]) == ("DRAFT", run["run_number"], "33000.00")
    assert "void it" in _refused(client.delete(f"{PAY}/runs/{run['id']}", headers=admin_headers), 409)
    assert _act(client, admin_headers, again, "confirm")["run_number"] == run["run_number"]
    void = _act(client, admin_headers, again, "void", reason="ทำใหม่")
    assert (void["status"], void["void_reason"]) == ("VOID", "ทำใหม่")
    assert "VOID" in _act(client, admin_headers, again, "void", 409, reason="x")
    assert _paid(client, admin_headers, owner)["run_number"] != run["run_number"]


def test_the_slip(client, admin_headers, owner, monkeypatch):
    run = _ok(_draft(client, admin_headers, owner), 201)
    url = f"{PAY}/runs/{run['id']}/items/{run['items'][0]['id']}/slip"
    assert client.get(url, headers=admin_headers).content.startswith(b"%PDF")
    paid = _act(client, admin_headers, _act(client, admin_headers, run, "confirm"), "pay")
    printed, paragraph = [], payroll_pdf._p
    monkeypatch.setattr(payroll_pdf, "_p", lambda words, style: printed.append(words) or paragraph(words, style))
    response = client.get(url, headers=admin_headers)
    words = "\n".join(printed)
    assert paid["run_number"] in words and "ธันวาคม 2569" in words and "not proof of income" in words
    assert words.count("30,000.00") == 3 and "(สามหมื่นบาทถ้วน)" in words
    assert response.headers["cache-control"] == "no-store"
    _refused(client.get(f"{PAY}/runs/{run['id']}/items/999999/slip", headers=admin_headers), 404)
    _refused(client.get(f"{PAY}/runs/999999", headers=admin_headers), 404)
    _act(client, admin_headers, paid, "void", reason="x")
    assert client.get(url, headers=admin_headers).status_code == 200


# ================================================================ the ledger


def _profit(client, headers):
    data = _ok(client.get(f"{GL}/reports/profit-and-loss?date_from=2026-12-01&date_to=2026-12-31", headers=headers))
    return data["net_profit"]


def test_what_the_owner_takes_is_not_a_cost(client, admin_headers, db_session, ledger, owner):
    before = _profit(client, admin_headers)
    run = _paid(client, admin_headers, owner)
    posting = db_session.execute(select(GlPosting).where(GlPosting.source_type == "PAY_RUN")).scalar_one()
    assert posting.status == "POSTED" and posting.entry_date == TODAY
    assert run["ledger"]["journal_entry_id"] == posting.journal_entry_id and run["ledger"]["entry_number"].startswith("JV-")
    assert _by_account(db_session, posting.journal_entry_id) == {
        "3004": (Decimal("30000.00"), Decimal("0.00")), "1103": (Decimal("0.00"), Decimal("30000.00"))}
    assert "สมชาย" not in posting.description and run["run_number"] in posting.description
    assert _profit(client, admin_headers) == before
    sheet = _ok(client.get(f"{GL}/reports/balance-sheet?as_of=2026-12-31", headers=admin_headers))
    assert sheet["equity"]["total"] == "-30000.00" and sheet["asset"]["total"] == sheet["liabilities_and_equity"]
    _act(client, admin_headers, run, "void", reason="ผิด")
    db_session.expire_all()
    assert db_session.get(GlPosting, posting.id).status == "REVERSED"


def test_a_run_paid_while_posting_was_off_is_caught_up(client, admin_headers, admin_user, db_session, ledger, owner):
    _ok(_settings(client, admin_headers, False, date(2026, 12, 1)))
    assert _paid(client, admin_headers, owner)["ledger"] is None
    assert db_session.execute(select(GlPosting.id)).first() is None
    _ok(_settings(client, admin_headers, True, date(2026, 12, 1)))
    with TestingSessionLocal() as db:
        work = db.execute(select(PayRun.id)).scalar_one()
        gl_document_posting._handle_document(db, "RECORD", "PAY_RUN", work, date(2026, 12, 1), db.get(User, admin_user.id))
    assert db_session.execute(select(GlPosting.status)).scalar_one() == "POSTED"


def test_wages_are_a_cost_and_the_owner_is_not(client, admin_headers, admin_user, db_session, ledger, owner):
    """Employees can't be paid through the API yet: the lines a mixed run will post."""
    staff = _add(client, admin_headers, kind="EMPLOYEE", first_name="ก", amount="12000.00")
    run = _ok(_draft(client, admin_headers, owner), 201)
    rate = db_session.execute(select(EmployeePayRate).where(EmployeePayRate.employee_id == staff["id"])).scalar_one()
    stored = db_session.get(PayRun, run["id"])
    stored.items.append(pay_run_service.PayRunItem(
        line_no=2, employee_id=staff["id"], kind="EMPLOYEE", pay_rate_id=rate.id, pay_basis="MONTHLY",
        rate=rate.amount, gross=rate.amount, net=rate.amount))
    stored.pay_date, stored.method = TODAY, "CASH"
    db_session.flush()
    lines = gl_document_posting.gl_document_lines.build(db_session, "PAY_RUN", stored.id).lines.result()
    assert {(line["role"], line["debit"], line["credit"]) for line in lines} == {
        ("OWNER_DRAWINGS", "30000.00", "0.00"), ("WAGES", "12000.00", "0.00"), ("CASH", "0.00", "42000.00")}
    db_session.rollback()
    assert db_session.get(Employee, staff["id"]).kind == "EMPLOYEE"
