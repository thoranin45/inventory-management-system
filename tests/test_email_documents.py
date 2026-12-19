"""I1: email a document (PDF attached) through the outbox; SMTP sending and its failures."""
import smtplib
from email import message_from_bytes, policy

import pytest
from pydantic import ValidationError
from sqlalchemy import select, text

from app.core.config import settings
from app.models import AuditLog, OutboxMessage
from app.services import email_service
from app.services import outbox_dispatcher as dispatcher
from app.services.document_pdf import KINDS
from tests.conftest import TestingSessionLocal
from tests.test_invoices import URL as INVOICES, _act, _draft, _issued, customer, make_order  # noqa: F401
from tests.test_payments import _paid
from tests.test_phase9_config import _settings

API = "/api/v1/integrations/email"


@pytest.fixture(autouse=True)
def clean_outbox():
    def wipe():
        with TestingSessionLocal() as db:
            db.execute(text("DELETE FROM outbox_messages"))
            db.commit()

    wipe()
    yield
    wipe()


@pytest.fixture
def simulate(monkeypatch):
    monkeypatch.setattr(settings, "outbound_mode", "simulate")


@pytest.fixture
def smtp_settings(monkeypatch):
    for name, value in {"smtp_host": "smtp.example.com", "smtp_port": 587, "smtp_security": "starttls",
                        "smtp_username": "ims@example.com", "smtp_password": "password",
                        "email_from": "ims@example.com", "email_from_name": "บริษัท ตัวอย่าง จำกัด",
                        "email_reply_to": "sales@example.com"}.items():
        monkeypatch.setattr(settings, name, value)


@pytest.fixture
def invoice(client, admin_headers, make_order, customer, db_session):
    customer.email = "buyer@example.com"
    db_session.commit()
    return _issued(client, admin_headers, make_order())


def _body(invoice, **extra):
    return {"kind": "invoice", "doc_id": invoice["id"], "to": ["buyer@example.com"],
            "subject": f"ใบแจ้งหนี้ {invoice['invoice_number']}", "message": "เรียน ลูกค้า\nตามไฟล์แนบ", **extra}


def _queue(client, headers, body):
    response = client.post(f"{API}/send", json=body, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _row(message_id):
    with TestingSessionLocal() as db:
        return db.get(OutboxMessage, message_id)


class Transport:
    """Stands in for the SMTP call: records each email, or raises ``error``."""

    def __init__(self, error=None):
        self.sent, self.error = [], error

    def __call__(self, msg):
        if self.error is not None:
            raise self.error
        self.sent.append(msg)


def _dispatch(mode="live", transport=None):
    return dispatcher.dispatch_due(TestingSessionLocal, mode=mode, email_transport=transport,
                                   sender=lambda m: pytest.fail("no webhook expected"))


# ---------------------------------------------------------------- settings and status


def test_status_reports_email_settings_without_the_password(client, admin_headers, smtp_settings):
    body = client.get("/api/v1/integrations/status", headers=admin_headers).json()["data"]
    assert body["email"] == {"mode": "off", "configured": True, "from_address": "ims@example.com",
                             "from_name": "บริษัท ตัวอย่าง จำกัด", "reply_to": "sales@example.com",
                             "host": "smtp.example.com", "port": 587, "security": "starttls"}
    assert "password" not in str(body).lower()


def test_email_is_set_up_only_with_a_host_and_a_sender():
    assert _settings(smtp_host="smtp.example.com", email_from="a@example.com").email_configured is True
    assert _settings(smtp_host="  ", email_from="a@example.com").email_configured is False
    assert _settings(smtp_host="smtp.example.com").email_configured is False
    assert _settings(smtp_security=" SSL ").smtp_security == "ssl"
    assert _settings().outbound_mode == "off"  # nothing leaves a server that was not told to send


def test_production_refuses_an_smtp_password_without_encryption():
    prod = dict(env="production", cors_origins="https://app.example.com", smtp_password="password")
    assert _settings(**prod).smtp_security == "starttls"
    with pytest.raises(ValidationError, match="SMTP_SECURITY=none"):
        _settings(**prod, smtp_security="none")
    assert _settings(env="development", smtp_password="password", smtp_security="none").smtp_security == "none"


def test_the_smtp_password_never_shows_in_the_settings_repr():
    configured = _settings(smtp_host="smtp.example.com", smtp_password="s3cr3t-value-for-repr")
    assert "s3cr3t-value-for-repr" not in repr(configured)
    assert "s3cr3t-value-for-repr" not in str(configured)


def test_only_admins_reach_document_email(client, warehouse_headers, invoice):
    for method, path, kwargs in [("get", f"/defaults?kind=invoice&doc_id={invoice['id']}", {}),
                                 ("get", f"/messages?kind=invoice&doc_id={invoice['id']}", {}),
                                 ("post", "/send", {"json": _body(invoice)}),
                                 ("post", "/test", {"json": {"to": "a@example.com"}})]:
        assert getattr(client, method)(f"{API}{path}", headers=warehouse_headers, **kwargs).status_code == 403
        assert getattr(client, method)(f"{API}{path}", **kwargs).status_code == 401


# ---------------------------------------------------------------- the form's defaults


def test_defaults_fill_the_customer_email_and_a_thai_subject(client, admin_headers, invoice):
    body = client.get(f"{API}/defaults?kind=invoice&doc_id={invoice['id']}", headers=admin_headers).json()["data"]
    assert body["to"] == ["buyer@example.com"] and body["party"] == "customer"
    assert body["number"] == invoice["invoice_number"] and body["sendable"] is True
    assert body["subject"].startswith(f"ใบแจ้งหนี้ {invoice['invoice_number']}")
    assert invoice["invoice_number"] in body["message"] and body["message"].startswith("เรียน ลูกค้า")
    assert body["email"]["mode"] == "off"


def test_defaults_for_a_draft_say_it_cannot_be_sent(client, admin_headers, make_order):
    draft = _draft(client, admin_headers, make_order())
    body = client.get(f"{API}/defaults?kind=invoice&doc_id={draft['id']}", headers=admin_headers).json()["data"]
    assert body["sendable"] is False and body["to"] == []


@pytest.mark.parametrize("query, code", [("kind=nope&doc_id=1", 422), ("kind=invoice&doc_id=999999", 404),
                                         ("kind=invoice", 422), ("kind=invoice&doc_id=0", 422)])
def test_defaults_refuse_unknown_documents(client, admin_headers, query, code):
    assert client.get(f"{API}/defaults?{query}", headers=admin_headers).status_code == code


# ---------------------------------------------------------------- queueing


def test_nothing_is_queued_while_sending_is_off(client, admin_headers, invoice):
    response = client.post(f"{API}/send", json=_body(invoice), headers=admin_headers)
    assert response.status_code == 409 and "OUTBOUND_MODE=off" in response.text
    assert client.post(f"{API}/test", json={"to": "a@example.com"}, headers=admin_headers).status_code == 409


def test_live_without_smtp_settings_refuses_to_queue(client, admin_headers, invoice, monkeypatch):
    monkeypatch.setattr(settings, "outbound_mode", "live")
    response = client.post(f"{API}/send", json=_body(invoice), headers=admin_headers)
    assert response.status_code == 409 and "SMTP_HOST" in response.text


def test_queueing_is_audited_without_the_addresses_and_listed_on_the_document(
        client, admin_headers, invoice, simulate):
    queued = _queue(client, admin_headers, _body(invoice, cc=["acc@example.com", "ACC@example.com"]))
    assert queued["status"] == "PENDING" and queued["to"] == ["buyer@example.com"]
    assert queued["cc"] == ["acc@example.com"]  # duplicates dropped, case-insensitively
    row = _row(queued["id"])
    assert (row.channel, row.event_type) == ("email", "email.document")
    assert row.payload["number"] == invoice["invoice_number"] and row.payload["requested_by"].startswith("admin_test")
    with TestingSessionLocal() as db:
        audit = db.execute(select(AuditLog).where(AuditLog.action == "EMAIL_DOCUMENT")
                           .order_by(AuditLog.id.desc())).scalars().first()
    assert (audit.table_name, audit.record_id) == ("invoices", invoice["id"])
    assert "2 recipient(s)" in audit.description and "@" not in audit.description

    history = client.get(f"{API}/messages?kind=invoice&doc_id={invoice['id']}", headers=admin_headers).json()["data"]
    assert [m["id"] for m in history] == [queued["id"]]
    other = client.get(f"{API}/messages?kind=quotation&doc_id={invoice['id']}", headers=admin_headers).json()["data"]
    assert other == []


def test_drafts_and_voided_documents_are_not_sent(client, admin_headers, make_order, invoice, simulate):
    draft = _draft(client, admin_headers, make_order())
    response = client.post(f"{API}/send", json=_body(draft), headers=admin_headers)
    assert response.status_code == 409 and "DRAFT" in response.text
    assert _act(client, admin_headers, INVOICES, invoice["id"], "void", json={"reason": "ผิด"}).status_code == 200
    response = client.post(f"{API}/send", json=_body(invoice), headers=admin_headers)
    assert response.status_code == 409 and "VOID" in response.text


@pytest.mark.parametrize("change", [
    {"to": []}, {"to": ["   "]}, {"to": ["not-an-address"]}, {"to": ["a@b"]}, {"to": ["a@example.com, b@example.com"]},
    {"to": [f"u{i}@example.com" for i in range(6)]}, {"cc": ["bad address@example.com"]},
    {"subject": "   "}, {"subject": "x" * 201}, {"message": "x" * 4001}, {"kind": "nope"}, {"extra": 1},
])
def test_invalid_requests_are_refused(client, admin_headers, invoice, simulate, change):
    response = client.post(f"{API}/send", json=_body(invoice, **change), headers=admin_headers)
    assert response.status_code == 422, response.text


def test_a_subject_is_kept_to_one_line(client, admin_headers, invoice, simulate):
    queued = _queue(client, admin_headers, _body(invoice, subject="ใบแจ้งหนี้\r\nBcc: evil@example.com"))
    assert queued["subject"] == "ใบแจ้งหนี้ Bcc: evil@example.com"


# ---------------------------------------------------------------- sending


def test_simulate_builds_the_email_but_never_sends(client, admin_headers, invoice, simulate, monkeypatch):
    queued = _queue(client, admin_headers, _body(invoice))
    rendered = []
    real_build = email_service.build_message
    monkeypatch.setattr(email_service, "build_message", lambda *a: rendered.append(1) or real_build(*a))
    assert _dispatch(mode="simulate", transport=Transport(AssertionError("simulate sent"))) == {"SIMULATED": 1}
    assert rendered == [1] and _row(queued["id"]).status == "SIMULATED"


def test_long_thai_names_and_subjects_reach_the_server_unchanged(client, admin_headers, invoice, smtp_settings,
                                                               monkeypatch):
    # Python's header folder split long Thai encoded words and added spaces
    # inside them ("คลั งสินค้า"), differently on each 3.12 patch release.
    name = "บริษัท ทดสอบคลังสินค้า จำกัด (สำนักงานใหญ่)"
    subject = "ใบแจ้งหนี้ INV-2026-0004 จาก บริษัท ทดสอบคลังสินค้า จำกัด ครบกำหนด 16 ธันวาคม 2569"
    monkeypatch.setattr(settings, "outbound_mode", "live")
    monkeypatch.setattr(settings, "email_from_name", name)
    _queue(client, admin_headers, _body(invoice, subject=subject))
    transport = Transport()
    assert _dispatch(transport=transport) == {"SENT": 1}
    (msg,) = transport.sent
    raw = msg.as_bytes()
    assert max(len(line) for line in raw.split(b"\r\n")) <= 998
    parsed = message_from_bytes(raw, policy=policy.default)
    assert parsed["From"].addresses[0].display_name == name
    assert parsed["Subject"] == subject


def test_live_sends_the_pdf_with_thai_headers(client, admin_headers, invoice, smtp_settings, monkeypatch):
    monkeypatch.setattr(settings, "outbound_mode", "live")
    queued = _queue(client, admin_headers, _body(invoice, cc=["acc@example.com"]))
    transport = Transport()
    assert _dispatch(transport=transport) == {"SENT": 1}
    (msg,) = transport.sent
    parsed = message_from_bytes(msg.as_bytes(), policy=policy.default)  # what the server receives
    assert parsed["From"].addresses[0].display_name == "บริษัท ตัวอย่าง จำกัด"
    assert parsed["From"].addresses[0].addr_spec == "ims@example.com"
    assert parsed["To"] == "buyer@example.com" and parsed["Cc"] == "acc@example.com"
    assert parsed["Reply-To"] == "sales@example.com"
    assert parsed["Subject"] == f"ใบแจ้งหนี้ {invoice['invoice_number']}"
    assert parsed["Message-ID"] == f"<ims-outbox-{queued['id']}@example.com>"
    assert email_service.recipients_of(msg) == ["buyer@example.com", "acc@example.com"]
    (attachment,) = list(parsed.iter_attachments())
    assert attachment.get_content_type() == "application/pdf"
    assert attachment.get_filename() == f"{invoice['invoice_number']}.pdf"
    assert attachment.get_content().startswith(b"%PDF")
    assert "ตามไฟล์แนบ" in parsed.get_body(("plain",)).get_content()
    row = _row(queued["id"])
    assert (row.status, row.last_status_code, row.sent_at is not None) == ("SENT", 250, True)


def test_a_receipt_goes_out_with_its_own_pdf(client, admin_headers, invoice, customer, smtp_settings, monkeypatch):
    receipt = _paid(client, admin_headers, customer.id, [(invoice["id"], "761.26")])
    monkeypatch.setattr(settings, "outbound_mode", "live")
    _queue(client, admin_headers, {**_body(invoice), "kind": "payment_receipt", "doc_id": receipt["id"]})
    transport = Transport()
    assert _dispatch(transport=transport) == {"SENT": 1}
    (attachment,) = list(transport.sent[0].iter_attachments())
    assert attachment.get_filename() == f"{receipt['receipt_number']}.pdf"


def test_a_document_voided_before_sending_is_cancelled(client, admin_headers, invoice, smtp_settings, monkeypatch):
    monkeypatch.setattr(settings, "outbound_mode", "live")
    queued = _queue(client, admin_headers, _body(invoice))
    assert _act(client, admin_headers, INVOICES, invoice["id"], "void", json={"reason": "ผิด"}).status_code == 200
    transport = Transport()
    assert _dispatch(transport=transport) == {"CANCELLED": 1}
    assert transport.sent == [] and "VOID" in _row(queued["id"]).last_error


def test_live_without_smtp_settings_at_send_time_fails_at_once(client, admin_headers, invoice, simulate, monkeypatch):
    queued = _queue(client, admin_headers, _body(invoice))  # queued under simulate, then the mode changed
    monkeypatch.setattr(settings, "outbound_mode", "live")
    assert _dispatch(transport=Transport()) == {"DEAD": 1}
    assert "not set up" in _row(queued["id"]).last_error


@pytest.mark.parametrize("error, final, code", [
    (smtplib.SMTPAuthenticationError(535, b"5.7.8 bad credentials"), "DEAD", 535),
    (smtplib.SMTPRecipientsRefused({"buyer@example.com": (550, b"no such user")}), "DEAD", 550),
    (smtplib.SMTPRecipientsRefused({"buyer@example.com": (450, b"mailbox busy")}), "PENDING", 450),
    (smtplib.SMTPSenderRefused(553, b"sender not allowed", "ims@example.com"), "DEAD", 553),
    (smtplib.SMTPDataError(451, b"try again later"), "PENDING", 451),
    (smtplib.SMTPServerDisconnected("Connection unexpectedly closed"), "PENDING", None),
    (ConnectionRefusedError(111, "Connection refused"), "PENDING", None),
    (TimeoutError("timed out"), "PENDING", None),
])
def test_smtp_failures_retry_only_when_it_can_help(client, admin_headers, invoice, smtp_settings, monkeypatch,
                                                   error, final, code):
    monkeypatch.setattr(settings, "outbound_mode", "live")
    queued = _queue(client, admin_headers, _body(invoice))
    assert _dispatch(transport=Transport(error)) == {final: 1}
    row = _row(queued["id"])
    assert row.last_status_code == code and row.last_error
    assert "password" not in row.last_error.lower() or "SMTP_PASSWORD" in row.last_error


def test_a_test_email_is_queued_and_simulated(client, admin_headers, simulate):
    response = client.post(f"{API}/test", json={"to": " admin@example.com "}, headers=admin_headers)
    assert response.status_code == 201, response.text
    queued = response.json()["data"]
    assert queued["event_type"] == "email.test" and queued["to"] == ["admin@example.com"]
    assert _dispatch(mode="simulate") == {"SIMULATED": 1}
    assert client.post(f"{API}/test", json={"to": "nope"}, headers=admin_headers).status_code == 422


def test_an_unknown_channel_is_not_retried(db_session):
    db_session.add(OutboxMessage(channel="line", event_type="line.test", event_id=__import__("uuid").uuid4(),
                                 payload={}))
    db_session.commit()
    assert _dispatch() == {"DEAD": 1}


# ---------------------------------------------------------------- the SMTP call


class FakeSMTP:
    instances: list["FakeSMTP"] = []

    def __init__(self, host, port, timeout=None, context=None):
        self.args, self.calls = (host, port, timeout, context is not None), []
        FakeSMTP.instances.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.calls.append("quit")

    def ehlo(self):
        self.calls.append("ehlo")

    def starttls(self, context=None):
        self.calls.append(("starttls", context is not None))

    def login(self, user, password):
        self.calls.append(("login", user, password == "password"))

    def send_message(self, msg, to_addrs=None):
        self.calls.append(("send", tuple(to_addrs)))


@pytest.mark.parametrize("security, cls_name, expected", [
    ("starttls", "SMTP", ["ehlo", ("starttls", True), "ehlo", ("login", "ims@example.com", True)]),
    ("ssl", "SMTP_SSL", ["ehlo", ("login", "ims@example.com", True)]),
    ("none", "SMTP", ["ehlo", ("login", "ims@example.com", True)]),
])
def test_smtp_send_uses_the_configured_security(smtp_settings, monkeypatch, security, cls_name, expected):
    FakeSMTP.instances = []
    monkeypatch.setattr(settings, "smtp_security", security)
    monkeypatch.setattr(email_service.smtplib, cls_name, FakeSMTP)
    msg = email_service.EmailMessage()
    msg["To"], msg["Cc"] = "a@example.com", "b@example.com"
    msg.set_content("x")
    email_service.smtp_send(msg)
    (server,) = FakeSMTP.instances
    assert server.args[:3] == ("smtp.example.com", 587, settings.smtp_timeout_seconds)
    assert server.args[3] is (security == "ssl")
    assert server.calls == [*expected, ("send", ("a@example.com", "b@example.com")), "quit"]


def test_no_login_without_a_user_name(smtp_settings, monkeypatch):
    FakeSMTP.instances = []
    monkeypatch.setattr(settings, "smtp_username", None)
    monkeypatch.setattr(email_service.smtplib, "SMTP", FakeSMTP)
    msg = email_service.EmailMessage()
    msg["To"] = "a@example.com"
    email_service.smtp_send(msg)
    assert not any(isinstance(c, tuple) and c[0] == "login" for c in FakeSMTP.instances[0].calls)


def test_only_issued_documents_of_seven_kinds_can_be_emailed():
    assert set(KINDS) == {"quotation", "invoice", "adjustment_note", "billing_note", "payment_receipt",
                          "purchase_order", "payment_voucher"}
    for kind in KINDS.values():
        assert "DRAFT" not in kind.sendable and "VOID" not in kind.sendable and "CANCELLED" not in kind.sendable
