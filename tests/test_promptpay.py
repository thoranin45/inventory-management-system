"""I3: PromptPay payment QR on invoices and billing notes, and the company's PromptPay id."""
from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import text

import app.services.invoice_pdf as invoice_pdf
from app.models import BillingNote, Invoice
from app.services import document_pdf
from app.services.promptpay import crc16, display_id, matrix, normalize_promptpay_id, payload, request_for
from tests.test_company_profile import PROFILE, VALID_TAX_ID
from tests.test_invoices import URL, _act, _draft, _issued, customer, make_order  # noqa: F401
from tests.test_payments import BN, TOTAL, _paid

PROFILE_URL = "/api/v1/company-profile"
CHECK_URL = f"{PROFILE_URL}/promptpay-check"


# ---------------------------------------------------------------- payload

# Test vectors published with the promptpay-qr library (MIT, github.com/dtinth/promptpay-qr, index.test.js).
@pytest.mark.parametrize("target, amount, expected", [
    ("0801234567", None, "00020101021129370016A000000677010111011300668012345675802TH530376463046197"),
    ("080-123-4567", None, "00020101021129370016A000000677010111011300668012345675802TH530376463046197"),
    ("+66-89-123-4567", None, "00020101021129370016A000000677010111011300668912345675802TH5303764630429C1"),
    ("1111111111111", None, "00020101021129370016A000000677010111021311111111111115802TH530376463047B5A"),
    ("0123456789012", None, "00020101021129370016A000000677010111021301234567890125802TH530376463040CBD"),
    ("012345678901234", None, "00020101021129390016A00000067701011103150123456789012345802TH530376463049781"),
    ("000-000-0000", Decimal("4.22"),
     "00020101021229370016A000000677010111011300660000000005802TH530376454044.226304E469"),
])
def test_payload_matches_the_published_vectors(target, amount, expected):
    assert payload(target, amount) == expected


def test_crc_is_ccitt_false():
    assert crc16("123456789") == "29B1"  # the standard check value of CRC-16/CCITT-FALSE


def test_amount_makes_a_dynamic_qr_with_two_decimals():
    text_ = payload(VALID_TAX_ID, Decimal("1500"))
    assert text_.startswith("000201010212")  # 12 = dynamic (amount filled in)
    assert f"0213{VALID_TAX_ID}" in text_ and "54071500.00" in text_
    assert text_[-8:-4] == "6304" and text_[-4:] == crc16(text_[:-4])


@pytest.mark.parametrize("typed, stored", [
    (None, None), ("", None), ("  ", None),
    ("0-1055-36092-64-1", VALID_TAX_ID), ("๐๑๐๕๕๓๖๐๙๒๖๔๑", VALID_TAX_ID),
    ("081-234-5678", "0812345678"), ("081 234 5678", "0812345678"),
])
def test_promptpay_id_is_normalized(typed, stored):
    assert normalize_promptpay_id(typed) == stored


@pytest.mark.parametrize("typed", [
    "0105536092640",     # wrong check digit: a typo must not send money elsewhere
    "1812345678",        # 10 digits not starting with 0
    "081234567",         # 9 digits
    "010553609264",      # 12 digits
    "012345678901234",   # e-wallet ids are not taken
    "08x2345678",
])
def test_bad_promptpay_ids_are_refused(typed):
    with pytest.raises(ValueError, match="promptpay_id"):
        normalize_promptpay_id(typed)


def test_display_id_groups_digits():
    assert display_id(VALID_TAX_ID) == "0-1055-36092-64-1"
    assert display_id("0812345678") == "081-234-5678"
    assert display_id("123") == "123"


@pytest.mark.parametrize("target, amount", [
    (None, Decimal("1")), ("", Decimal("1")), (VALID_TAX_ID, None), (VALID_TAX_ID, Decimal("0")),
    (VALID_TAX_ID, Decimal("-5")), (VALID_TAX_ID, Decimal("10000000000.00")),
])
def test_no_qr_without_an_id_or_an_amount_to_pay(target, amount):
    assert request_for(target, amount, "payee") is None


def test_request_rounds_to_satang_and_carries_the_payee():
    request = request_for(VALID_TAX_ID, Decimal("10.005"), "บริษัท ตัวอย่าง จำกัด")
    assert request.amount == Decimal("10.01") and request.payee == "บริษัท ตัวอย่าง จำกัด"
    assert request.payload == payload(VALID_TAX_ID, Decimal("10.01"))
    assert request.target_display == "0-1055-36092-64-1"


def test_matrix_is_a_square_qr():
    modules = matrix(payload(VALID_TAX_ID, Decimal("247.17")))
    assert len(modules) >= 21 and all(len(row) == len(modules) for row in modules)
    assert modules[0][:7] == [True] * 7  # finder pattern in the corner, no quiet zone


def test_qr_drawing_has_the_quiet_zone():
    drawing = invoice_pdf.qr_drawing(payload(VALID_TAX_ID, Decimal("1.00")))
    assert drawing.width == invoice_pdf.QR_SIZE
    first_dark = drawing.contents[1]
    count = len(matrix(payload(VALID_TAX_ID, Decimal("1.00")))) + 2 * invoice_pdf.QR_QUIET_MODULES
    assert first_dark.x == pytest.approx(invoice_pdf.QR_QUIET_MODULES * invoice_pdf.QR_SIZE / count)


# ---------------------------------------------------------------- company profile


@pytest.fixture
def with_promptpay(client, admin_headers):
    """The company profile with a PromptPay id; cleared afterwards so other tests print no QR."""
    saved = client.put(PROFILE_URL, json={**PROFILE, "promptpay_id": "0-1055-36092-64-1"}, headers=admin_headers)
    assert saved.status_code == 200, saved.text
    yield saved.json()["data"]
    assert client.put(PROFILE_URL, json=PROFILE, headers=admin_headers).status_code == 200


def _last_audit(db_session):
    return db_session.execute(text(
        "SELECT description FROM audit_logs WHERE table_name = 'company_profile' ORDER BY id DESC LIMIT 1"
    )).scalar_one()


def test_promptpay_id_is_saved_audited_and_cleared(client, admin_headers, warehouse_headers, db_session):
    assert client.put(PROFILE_URL, json=PROFILE, headers=admin_headers).status_code == 200
    saved = client.put(PROFILE_URL, json={**PROFILE, "promptpay_id": "0-1055-36092-64-1"}, headers=admin_headers)
    assert saved.status_code == 200 and saved.json()["data"]["promptpay_id"] == VALID_TAX_ID
    assert _last_audit(db_session) == "PromptPay none -> ...2641; Changed: promptpay_id"
    assert client.get(PROFILE_URL, headers=warehouse_headers).json()["data"]["promptpay_id"] == VALID_TAX_ID

    client.put(PROFILE_URL, json={**PROFILE, "promptpay_id": "0812345678", "phone": "02-111-1111"},
               headers=admin_headers)
    assert _last_audit(db_session) == "PromptPay ...2641 -> ...5678; Changed: phone, promptpay_id"
    # PUT replaces the whole profile: leaving it out clears it.
    cleared = client.put(PROFILE_URL, json=PROFILE, headers=admin_headers).json()["data"]
    assert cleared["promptpay_id"] is None
    assert _last_audit(db_session) == "PromptPay ...5678 -> none; Changed: phone, promptpay_id"


def test_bad_promptpay_id_is_refused(client, admin_headers):
    response = client.put(PROFILE_URL, json={**PROFILE, "promptpay_id": "0105536092640"}, headers=admin_headers)
    assert response.status_code == 422
    assert "promptpay_id must be a valid 13-digit tax ID" in response.text


def test_database_refuses_a_malformed_id(db_session):
    db_session.execute(text("INSERT INTO company_profile (id) VALUES (1) ON CONFLICT (id) DO NOTHING"))
    with pytest.raises(Exception, match="ck_company_profile_promptpay_id_format"):
        db_session.execute(text("UPDATE company_profile SET promptpay_id = '12345' WHERE id = 1"))
        db_session.flush()
    db_session.rollback()


def test_check_qr_is_one_baht_for_the_saved_id(client, admin_headers, warehouse_headers, with_promptpay):
    response = client.get(CHECK_URL, headers=admin_headers)
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["promptpay_id"] == VALID_TAX_ID and data["promptpay_id_display"] == "0-1055-36092-64-1"
    assert data["amount"] == "1.00" and data["payee"] == PROFILE["legal_name_th"]
    assert data["payload"] == payload(VALID_TAX_ID, Decimal("1.00"))
    assert data["modules"] == ["".join("1" if d else "0" for d in row) for row in matrix(data["payload"])]
    assert client.get(CHECK_URL, headers=warehouse_headers).status_code == 403
    assert client.get(CHECK_URL).status_code == 401


def test_check_qr_needs_a_saved_id(client, admin_headers):
    assert client.put(PROFILE_URL, json=PROFILE, headers=admin_headers).status_code == 200
    assert client.get(CHECK_URL, headers=admin_headers).status_code == 404


# ---------------------------------------------------------------- documents


def _invoice_payment(db_session, invoice_id):
    db_session.expire_all()
    return document_pdf.invoice_payment(db_session, db_session.get(Invoice, invoice_id))


def test_no_qr_without_a_promptpay_id(client, admin_headers, make_order, db_session):
    assert client.put(PROFILE_URL, json=PROFILE, headers=admin_headers).status_code == 200
    invoice = _issued(client, admin_headers, make_order())
    assert _invoice_payment(db_session, invoice["id"]) is None


def test_invoice_qr_asks_for_the_balance_due(client, admin_headers, make_order, customer, db_session,
                                            with_promptpay):
    draft = _draft(client, admin_headers, make_order())
    assert _invoice_payment(db_session, draft["id"]) is None  # a draft preview is not a bill
    invoice = _act(client, admin_headers, URL, draft["id"], "issue").json()["data"]
    full = _invoice_payment(db_session, invoice["id"])
    assert full.amount == TOTAL and full.payee == PROFILE["legal_name_th"]
    assert full.payload == payload(VALID_TAX_ID, TOTAL)

    _paid(client, admin_headers, customer.id, [(invoice["id"], "400.00")])
    assert _invoice_payment(db_session, invoice["id"]).amount == TOTAL - Decimal("400.00")
    _paid(client, admin_headers, customer.id, [(invoice["id"], str(TOTAL - Decimal("400.00")))])
    assert _invoice_payment(db_session, invoice["id"]) is None  # fully paid: nothing to scan


def test_voided_invoice_has_no_qr(client, admin_headers, make_order, db_session, with_promptpay):
    invoice = _issued(client, admin_headers, make_order())
    _act(client, admin_headers, URL, invoice["id"], "void", json={"reason": "ออกผิดใบ"})
    assert _invoice_payment(db_session, invoice["id"]) is None


def test_billing_note_qr_asks_for_what_its_invoices_still_owe(client, admin_headers, make_order, customer,
                                                              db_session, with_promptpay):
    first, second = (_issued(client, admin_headers, make_order()) for _ in range(2))
    note = client.post(BN, json={"customer_id": customer.id, "invoice_ids": [first["id"], second["id"]]},
                       headers=admin_headers).json()["data"]

    def payment():
        db_session.expire_all()
        bill = db_session.get(BillingNote, note["id"])
        invoices = {i.id: i for i in db_session.query(Invoice).filter(Invoice.id.in_([first["id"], second["id"]]))}
        return document_pdf.billing_payment(db_session, bill, invoices)

    assert payment() is None  # draft
    _act(client, admin_headers, BN, note["id"], "issue")
    assert payment().amount == 2 * TOTAL
    _paid(client, admin_headers, customer.id, [(first["id"], str(TOTAL))])
    assert payment().amount == TOTAL


def test_issued_pdfs_print_the_qr(client, admin_headers, make_order, customer, with_promptpay, monkeypatch):
    printed = []
    real = invoice_pdf.payment_block

    def spy(payment, printed_total, today, s):
        printed.append((payment.amount, Decimal(printed_total)))
        return real(payment, printed_total, today, s)

    monkeypatch.setattr(invoice_pdf, "payment_block", spy)
    invoice = _issued(client, admin_headers, make_order())
    _paid(client, admin_headers, customer.id, [(invoice["id"], "61.26")])
    response = client.get(f"{URL}/{invoice['id']}/pdf", headers=admin_headers)
    assert response.status_code == 200 and response.content.startswith(b"%PDF")
    assert printed == [(Decimal("700.00"), TOTAL)]  # the balance, under a grand total that differs

    note = client.post(BN, json={"customer_id": customer.id, "invoice_ids": [invoice["id"]]},
                       headers=admin_headers).json()["data"]
    _act(client, admin_headers, BN, note["id"], "issue")
    assert client.get(f"{BN}/{note['id']}/pdf", headers=admin_headers).status_code == 200
    assert printed[-1] == (Decimal("700.00"), Decimal("700.00"))

    # Receipts and quotations never carry a payment QR.
    assert len(printed) == 2


def _block_lines(request, printed_total):
    block = invoice_pdf.payment_block(request, printed_total, date(2026, 12, 19), invoice_pdf._styles("t"))
    box = block._content[0]
    return len(box._cellvalues[0][1])


def test_payment_block_says_when_the_amount_is_a_balance():
    no_payee = request_for(VALID_TAX_ID, Decimal("700.00"), None)
    assert _block_lines(no_payee, Decimal("700.00")) == 4  # title, amount, PromptPay id, "check the payee"
    assert _block_lines(no_payee, TOTAL) == 5  # + "balance on <date> after payments and credit notes"
    assert _block_lines(request_for(VALID_TAX_ID, Decimal("700.00"), "บริษัท"), Decimal("700.00")) == 5  # + payee
