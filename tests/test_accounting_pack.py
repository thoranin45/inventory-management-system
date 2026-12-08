"""F5: the accounting pack (one workbook per period for the accountant)."""
from datetime import date, timedelta
from decimal import Decimal
from io import BytesIO

from openpyxl import load_workbook

from app.services.accounting_pack_service import default_period, export_filename
from tests import test_costing as costing
from tests import test_payables as payables
from tests import test_sales_order as sales

PACK = "/api/v1/accounting-pack"


def _summary(client, headers, day: str) -> dict:
    response = client.get(PACK, headers=headers, params={"date_from": day, "date_to": day})
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _doc(summary: dict, sheet: str) -> dict:
    return next(d for d in summary["documents"] if d["sheet"] == sheet)


def _delta(after: dict, before: dict, sheet: str, key: str) -> Decimal:
    return Decimal(str(_doc(after, sheet)[key])) - Decimal(str(_doc(before, sheet)[key]))


def _rows(ws) -> list[list]:
    return [list(r) for r in ws.iter_rows(values_only=True)]


def test_pack_lists_documents_counts_only_issued_and_splits_wht(client, admin_headers, business_date):
    day = business_date.get().isoformat()
    before = _summary(client, admin_headers, day)

    customer = sales._create_customer(client, admin_headers)
    product = costing._product(client, admin_headers, batch=False)
    costing._receive(client, admin_headers, product, "10", "20.00")
    kept = costing._invoice(client, admin_headers,
                            costing._ship(client, admin_headers, customer["id"], product["id"], 2, 50)["sales_order_id"])
    voided = costing._invoice(client, admin_headers,
                              costing._ship(client, admin_headers, customer["id"], product["id"], 1, 50)["sales_order_id"])
    response = client.post(f"/api/v1/invoices/{voided['id']}/void", headers=admin_headers, json={"reason": "ผิดใบ"})
    assert response.status_code == 200, response.text
    receipt = client.post("/api/v1/payment-receipts", headers=admin_headers, json={
        "customer_id": customer["id"], "method": "TRANSFER",
        "allocations": [{"invoice_id": kept["id"], "amount": "97.00", "wht_amount": "3.00",
                         "wht_certificate_no": "CW-1"}]})
    assert receipt.status_code == 201, receipt.text

    supplier = payables._supplier(client, admin_headers, tax_id="0105536092641")
    bill = payables._bill(client, admin_headers, supplier, [{"description": "ค่าขนส่ง", "quantity": "1",
                                                              "unit_price": "200.00"}])
    voucher = payables._pay(client, admin_headers, supplier, [
        {"supplier_bill_id": bill["id"], "amount": "194.00", "wht_amount": "6.00", "wht_certificate_no": "PW-1"}])
    assert voucher.status_code == 201, voucher.text
    # A VAT-registered supplier: 100 + 7 VAT; WHT 3% is on the 100 before VAT.
    vat_bill = payables._bill(client, admin_headers, supplier, [{"description": "ค่าบริการ", "quantity": "1",
                                                                  "unit_price": "100.00"}], vat_amount="7.00")
    assert vat_bill["grand_total"] == "107.00"
    vat_voucher = payables._pay(client, admin_headers, supplier, [
        {"supplier_bill_id": vat_bill["id"], "amount": "104.00", "wht_amount": "3.00", "wht_certificate_no": "PW-2"}])
    assert vat_voucher.status_code == 201, vat_voucher.text

    after = _summary(client, admin_headers, day)
    assert _delta(after, before, "invoices", "issued") == 1 and _delta(after, before, "invoices", "void") == 1
    assert _delta(after, before, "invoices", "total") == Decimal(kept["grand_total"])  # the void one never counts
    assert (_delta(after, before, "receipts", "total"), _delta(after, before, "receipts", "wht")) == (97, 3)
    assert _delta(after, before, "bills", "total") == 307
    assert (_delta(after, before, "vouchers", "total"), _delta(after, before, "vouchers", "wht")) == (298, 9)
    assert Decimal(after["wht_withheld_by_us"]) - Decimal(before["wht_withheld_by_us"]) == 9
    assert Decimal(after["wht_withheld_from_us"]) - Decimal(before["wht_withheld_from_us"]) == 3
    assert Decimal(after["inventory_value"]) >= Decimal("140.00")  # 7 left at 20.00

    export = client.get(f"{PACK}/export", headers=admin_headers, params={"date_from": day, "date_to": day})
    assert export.status_code == 200, export.text
    assert export.headers["content-type"].startswith("application/vnd.openxmlformats")
    assert "accounting_pack_" in export.headers["content-disposition"]
    wb = load_workbook(BytesIO(export.content))
    assert wb.sheetnames == ["Summary", "Sales invoices", "Adjustment notes", "Receipts", "Supplier bills",
                             "Payment vouchers", "WHT", "Gross profit", "Inventory value (now)"]

    invoices = _rows(wb["Sales invoices"])
    assert invoices[0][:2] == ["Number", "Issue date"]
    by_number = {r[0]: r for r in invoices[1:]}
    assert by_number[voided["invoice_number"]][10] == "VOID"
    assert by_number[kept["invoice_number"]][9] == float(Decimal(kept["grand_total"]))
    assert isinstance(by_number[kept["invoice_number"]][1], (date,)) or hasattr(by_number[kept["invoice_number"]][1],
                                                                                  "year")
    total_row = invoices[-1]
    assert total_row[0] == "Total"
    issued_sum = sum(r[9] for r in invoices[1:-1] if r[10] == "ISSUED")
    assert abs(total_row[9] - issued_sum) < 0.005  # totals skip voided rows

    wht = _rows(wb["WHT"])
    assert any(r[7:10] == ["Amount before VAT (WHT base)", "VAT in amount", "Tax withheld"] for r in wht)
    paid = next(r for r in wht if r[10] == "PW-1")
    assert (paid[3], paid[7], paid[8], paid[9]) == ("0105536092641", 200.0, 0.0, 6.0)
    with_vat = next(r for r in wht if r[10] == "PW-2")
    assert (with_vat[7], with_vat[8], with_vat[9]) == (100.0, 7.0, 3.0)  # base excludes VAT
    assert any(r[10] == "CW-1" and r[9] == 3.0 and r[7] == 100.0 for r in wht)

    summary = _rows(wb["Summary"])
    assert summary[0][0] == "Accounting pack"
    assert any(r[0] == "Sales invoices" and r[2] >= 1 for r in summary)

    th = client.get(f"{PACK}/export", headers=admin_headers, params={"date_from": day, "date_to": day, "lang": "th"})
    assert th.status_code == 200
    assert load_workbook(BytesIO(th.content)).sheetnames[1] == "ใบแจ้งหนี้"


def test_period_rules_and_admin_only(client, admin_headers, warehouse_headers):
    default = client.get(PACK, headers=admin_headers)
    assert default.status_code == 200, default.text
    start, end = default_period()
    assert (default.json()["data"]["date_from"], default.json()["data"]["date_to"]) == (start.isoformat(),
                                                                                       end.isoformat())
    assert end.day >= 28 and start.day == 1 and end + timedelta(days=1) == date(end.year + (end.month == 12),
                                                                                end.month % 12 + 1, 1)
    assert client.get(PACK, headers=admin_headers, params={"date_from": "2026-01-01"}).status_code == 422
    assert client.get(PACK, headers=admin_headers,
                      params={"date_from": "2026-02-01", "date_to": "2026-01-01"}).status_code == 422
    assert client.get(PACK, headers=admin_headers,
                      params={"date_from": "2025-01-01", "date_to": "2026-01-02"}).status_code == 422
    assert client.get(PACK, headers=admin_headers,
                      params={"date_from": "2024-01-01", "date_to": "2024-12-31"}).status_code == 200
    empty = client.get(f"{PACK}/export", headers=admin_headers,
                       params={"date_from": "2001-01-01", "date_to": "2001-01-31"})
    assert empty.status_code == 200 and 'accounting_pack_2001-01.xlsx' in empty.headers["content-disposition"]
    assert _rows(load_workbook(BytesIO(empty.content))["Sales invoices"])[-1][0] == "Total"
    assert export_filename(date(2026, 3, 5), date(2026, 3, 9)) == "accounting_pack_20260305_20260309.xlsx"
    for path in (PACK, f"{PACK}/export"):
        assert client.get(path, headers=warehouse_headers).status_code == 403
        assert client.get(path).status_code == 401


def test_split_vat_keeps_the_sum():
    from app.services.accounting_pack_service import _split_vat
    assert _split_vat(Decimal("107.00"), "107.00", "7.00") == (Decimal("100.00"), Decimal("7.00"))
    assert _split_vat(Decimal("50.00"), "107.00", "7.00") == (Decimal("46.73"), Decimal("3.27"))
    assert _split_vat(Decimal("200.00"), "200.00", "0.00") == (Decimal("200.00"), Decimal("0.00"))
