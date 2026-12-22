"""t01a00000001: delivery and service lines on invoices, and invoices without a sales order."""
from decimal import Decimal

import pytest
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from app.models import AuditLog, CompanyProfile, GlPostingRule, Invoice, InvoiceItem
from app.services import cost_service
from tests.test_general_ledger import empty_ledger  # noqa: F401
from tests.test_gl_document_posting import _ok, _posted, _refused, _row, ledger, posting  # noqa: F401
from tests.test_invoices import (  # noqa: F401
    ADJ, URL, _act, _draft, _note, _return_receipt, customer, make_order,
)

SHIPPING = {"item_type": "SHIPPING", "description": "ค่าจัดส่ง", "unit_price": "60.00"}
SERVICE = {"item_type": "SERVICE", "description": "ค่าติดตั้ง", "quantity": "2.5", "unit_price": "400.00",
           "discount_amount": "100.00"}


def _service_invoice(client, headers, customer_id, charges=(SERVICE,), **extra):
    return client.post(URL, headers=headers, json={"customer_id": customer_id, "charges": list(charges), **extra})


def _update(client, headers, draft, **body):
    return client.put(f"{URL}/{draft['id']}", headers=headers, json={"credit_days": 30, **body})


def _lines(invoice):
    return [(i["line_no"], i["item_type"], i["quantity"], i["line_total"]) for i in invoice["items"]]


@pytest.fixture
def vat_company(db_session):
    """VAT 7% with prices that already include it, so the split of the amount before VAT has to round."""
    db_session.execute(delete(CompanyProfile))
    db_session.add(CompanyProfile(id=1, legal_name_th="บริษัท ทดสอบ จำกัด", address_th="กรุงเทพฯ",
                                  tax_id="0105536092641", branch_code="00000", vat_registered=True,
                                  vat_rate=Decimal("7.00"), prices_include_vat=True))
    db_session.commit()
    yield
    db_session.rollback()
    db_session.execute(delete(CompanyProfile))
    db_session.commit()


# ---------------------------------------------------------------- charges on an order's invoice


def test_charges_follow_the_product_lines_and_are_replaced_as_a_whole(client, admin_headers, make_order):
    draft = _draft(client, admin_headers, make_order())
    saved = _ok(_update(client, admin_headers, draft, charges=[SHIPPING, SERVICE],
                        items=[{"line_no": 2, "discount_amount": "50.00"}]))
    assert _lines(saved) == [(1, "PRODUCT", "1.125", "11.26"), (2, "PRODUCT", "3.000", "700.00"),
                             (3, "SHIPPING", "1.000", "60.00"), (4, "SERVICE", "2.500", "900.00")]
    assert (saved["subtotal"], saved["discount_total"], saved["grand_total"]) == ("1821.26", "150.00", "1671.26")
    assert saved["items"][2]["product_id"] is None and saved["items"][3]["description"] == "ค่าติดตั้ง"

    # An older page that knows nothing of charges keeps them; a new list replaces them.
    kept = _ok(_update(client, admin_headers, draft))
    assert [line[1] for line in _lines(kept)] == ["PRODUCT", "PRODUCT", "SHIPPING", "SERVICE"]
    assert kept["items"][3]["discount_amount"] == "0.00"
    fewer = _ok(_update(client, admin_headers, draft, charges=[SERVICE]))
    assert _lines(fewer)[2:] == [(3, "SERVICE", "2.500", "900.00")]
    none = _ok(_update(client, admin_headers, draft, charges=[]))
    assert len(none["items"]) == 2 and none["grand_total"] == "761.26"


@pytest.mark.parametrize("charge,code", [
    ({**SHIPPING, "item_type": "PRODUCT"}, 422),
    ({**SHIPPING, "description": "   "}, 422),
    ({**SHIPPING, "unit_price": "0"}, 422),
    ({**SHIPPING, "unit_price": "1.234"}, 422),
    ({**SHIPPING, "quantity": "0"}, 422),
    ({**SHIPPING, "discount_amount": "60.01"}, 422),
    ({**SHIPPING, "product_id": 1}, 422),
])
def test_bad_charges_are_refused(client, admin_headers, make_order, charge, code):
    draft = _draft(client, admin_headers, make_order())
    assert _update(client, admin_headers, draft, charges=[charge]).status_code == code
    assert len(_ok(client.get(f"{URL}/{draft['id']}", headers=admin_headers))["items"]) == 2


def test_a_charge_line_is_not_edited_as_a_product_line(client, admin_headers, make_order):
    draft = _draft(client, admin_headers, make_order())
    _ok(_update(client, admin_headers, draft, charges=[SHIPPING]))
    _refused(_update(client, admin_headers, draft, charges=[SHIPPING],
                     items=[{"line_no": 3, "discount_amount": "1.00"}]), 422)


def test_charges_never_belong_to_a_return(client, admin_headers, make_order, db_session, admin_user):
    order = make_order("COMPLETED")
    draft = _draft(client, admin_headers, order)
    _ok(_update(client, admin_headers, draft, charges=[SHIPPING]))
    invoice = _ok(_act(client, admin_headers, URL, draft["id"], "issue"))
    receipt = _return_receipt(db_session, order, admin_user, [(order.products[1], "3.000")])
    shipping = invoice["items"][2]
    shown = _ok(client.get(f"{URL}/{invoice['id']}", headers=admin_headers))
    assert [i["product_id"] for i in shown["return_receipts"][0]["items"]] == [order.products[1].id]
    refused = client.post(ADJ, headers=admin_headers,
                          json=_note(invoice, [(shipping["id"], "1", "60.00")], receipt_id=receipt.id))
    assert refused.status_code == 422
    # Taken off by hand it works like any other line.
    note = _ok(client.post(ADJ, headers=admin_headers, json=_note(invoice, [(shipping["id"], "1", "60.00")])), 201)
    assert note["grand_total"] == "60.00"


# ---------------------------------------------------------------- without a sales order


def test_service_invoice_from_draft_to_paid(client, admin_headers, customer, db_session, pdf_marks):
    customer.credit_term_days = 15
    db_session.commit()
    draft = _ok(_service_invoice(client, admin_headers, customer.id, [SERVICE, SHIPPING], notes=" งานเดือนธันวาคม "), 201)
    assert (draft["sales_order_id"], draft["sales_order_number"], draft["credit_days"], draft["notes"]) == (
        None, None, 15, "งานเดือนธันวาคม")
    assert _lines(draft) == [(1, "SERVICE", "2.500", "900.00"), (2, "SHIPPING", "1.000", "60.00")]
    assert draft["return_receipts"] == [] and draft["cost_summary"]["cost_complete"] is True

    issued = _ok(_act(client, admin_headers, URL, draft["id"], "issue"))
    assert issued["invoice_number"].startswith("INV-") and issued["grand_total"] == "960.00"
    assert (issued["cost_summary"]["revenue"], issued["cost_summary"]["cogs"]) == ("960.00", "0.00")
    row = next(r for r in client.get(URL, headers=admin_headers, params={"search": issued["invoice_number"]})
               .json()["data"]["items"] if r["id"] == issued["id"])
    assert row["sales_order_id"] is None and row["balance"] == "960.00"
    pdf = client.get(f"{URL}/{issued['id']}/pdf", headers=admin_headers)
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    paid = client.post("/api/v1/payment-receipts", headers=admin_headers, json={
        "customer_id": customer.id, "received_date": issued["issue_date"], "method": "TRANSFER",
        "allocations": [{"invoice_id": issued["id"], "amount": "931.20", "wht_amount": "28.80"}]})
    assert paid.status_code == 201, paid.text
    assert _ok(client.get(f"{URL}/{issued['id']}", headers=admin_headers))["payment_status"] == "PAID"
    slip = client.get(f"/api/v1/payment-receipts/{paid.json()['data']['id']}/pdf", headers=admin_headers,
                      params={"paper": "80mm"})
    assert slip.status_code == 200
    audit = db_session.execute(select(AuditLog).where(
        AuditLog.table_name == "invoices", AuditLog.record_id == draft["id"], AuditLog.action == "CREATE_INVOICE")
    ).scalar_one()
    assert "no sales order" in audit.description


def test_one_customer_can_have_several_service_invoices(client, admin_headers, customer):
    ids = {_ok(_service_invoice(client, admin_headers, customer.id), 201)["id"] for _ in range(2)}
    assert len(ids) == 2


@pytest.mark.parametrize("body,code", [
    ({}, 422),
    ({"customer_id": 1, "charges": []}, 422),
    ({"charges": [SERVICE]}, 422),
    ({"customer_id": 99999999, "charges": [SERVICE]}, 404),
    ({"sales_order_id": 1, "charges": [SERVICE]}, 422),
    ({"sales_order_id": 1, "customer_id": 1}, 422),
])
def test_an_invoice_needs_an_order_or_a_customer_with_charges(client, admin_headers, body, code):
    assert client.post(URL, headers=admin_headers, json=body).status_code == code


def test_a_service_invoice_never_loses_its_last_line(client, admin_headers, customer):
    draft = _ok(_service_invoice(client, admin_headers, customer.id), 201)
    assert "at least one line" in _refused(_update(client, admin_headers, draft, charges=[]), 422)
    assert len(_ok(client.get(f"{URL}/{draft['id']}", headers=admin_headers))["items"]) == 1


def test_warehouse_users_cannot_create_one(client, warehouse_headers, customer):
    assert _service_invoice(client, warehouse_headers, customer.id).status_code == 403


def test_the_database_keeps_products_and_charges_apart(db_session, customer, admin_user, make_order):
    invoice = Invoice(status="DRAFT", customer_id=customer.id, credit_days=0, created_by_user_id=admin_user.id)
    db_session.add(invoice)
    db_session.commit()
    product_id = make_order().products[0].id
    for item_type, product in (("PRODUCT", None), ("SERVICE", product_id), ("DEPOSIT", None)):
        db_session.add(InvoiceItem(invoice_id=invoice.id, line_no=1, item_type=item_type, product_id=product,
                                   description="x", quantity=1, unit_price=1, line_total=1))
        with pytest.raises(IntegrityError):
            db_session.commit()
        db_session.rollback()


# ---------------------------------------------------------------- reports and the ledger


def test_gross_profit_shows_delivery_and_services_on_their_own_rows(client, admin_headers, customer, business_date):
    day = business_date.get().isoformat()
    query = {"date_from": day, "date_to": day, "group_by": "product"}

    def rows():
        data = _ok(client.get(f"{URL}/gross-profit", headers=admin_headers, params=query))
        return {r["key"]: r for r in data["rows"] if r["key"] in ("SHIPPING", "SERVICE")}

    before = rows()
    draft = _ok(_service_invoice(client, admin_headers, customer.id, [SERVICE, SHIPPING]), 201)
    _ok(_act(client, admin_headers, URL, draft["id"], "issue"))
    after = rows()
    for key, amount in (("SERVICE", "900.00"), ("SHIPPING", "60.00")):
        gained = Decimal(after[key]["revenue"]) - Decimal(before.get(key, {"revenue": "0"})["revenue"])
        assert gained == Decimal(amount)
        assert (after[key]["label"], after[key]["cogs"], after[key]["quantity"], after[key]["cost_missing_quantity"]) == (
            None, "0.00", "0.000", "0.000")
    assert cost_service._HEADERS["th"]["SHIPPING"] == "ค่าจัดส่ง"
    export = client.get(f"{URL}/gross-profit/export", headers=admin_headers, params={**query, "lang": "th"})
    assert export.status_code == 200


def test_income_is_posted_by_kind_and_adds_up(client, admin_headers, make_order, posting, vat_company):  # noqa: F811
    # vat_company comes after posting, whose setup clears the company profile.
    draft = _draft(client, admin_headers, make_order())
    _ok(_update(client, admin_headers, draft, charges=[SHIPPING, SERVICE]))
    invoice = _ok(_act(client, admin_headers, URL, draft["id"], "issue"))
    posted = _posted("INVOICE", invoice["id"])
    assert posted["1110"] == invoice["grand_total"] == "1721.26"
    income = {code: -Decimal(posted[code]) for code in ("4101", "4102", "4104")}
    assert income == {"4101": Decimal("711.46"), "4102": Decimal("841.12"), "4104": Decimal("56.07")}
    assert sum(income.values()) == Decimal(invoice["vat_base"])
    assert posted["2110"] == f"-{invoice['vat_amount']}"


def test_a_missing_rule_only_makes_the_entry_wait(client, admin_headers, customer, db_session, posting):  # noqa: F811
    db_session.execute(delete(GlPostingRule).where(GlPostingRule.role == "SERVICE_INCOME"))
    db_session.commit()
    draft = _ok(_service_invoice(client, admin_headers, customer.id), 201)
    issued = _ok(_act(client, admin_headers, URL, draft["id"], "issue"))
    row = _row("INVOICE", issued["id"])
    assert (row.status, row.problem, row.problem_detail) == ("WAITING", "RULE_MISSING", "SERVICE_INCOME")
