"""Excel import: templates, cell readers, preview checks and all-or-nothing commit."""
import io
from datetime import date, datetime
from decimal import Decimal
from uuid import uuid4

import pytest
from openpyxl import Workbook, load_workbook

from app.models import (
    AuditLog,
    Category,
    Customer,
    InventoryMovement,
    Product,
    ProductBatch,
    StockBalance,
    StockTransaction,
    Supplier,
    Warehouse,
    WarehouseLocation,
)
from app.repositories.stock_repository import StockRepository
from app.services import import_sheets as sheets
from app.services.import_sheets import CellError, SheetError

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _uid() -> str:
    return uuid4().hex[:8].upper()


def _xlsx(headers: list, rows: list[list], *, blank_rows_before: int = 0) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.append(headers)
    for _ in range(blank_rows_before):
        ws.append([None] * len(headers))
    for row in rows:
        ws.append(row)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def _preview(client, headers, kind, content):
    return client.post(f"/api/v1/imports/{kind}/preview", headers=headers,
                       files={"file": ("data.xlsx", content, XLSX)})


def _commit(client, headers, kind, content, key=None):
    return client.post(f"/api/v1/imports/{kind}/commit",
                       headers={**headers, "Idempotency-Key": key or f"imp-{uuid4().hex}"},
                       files={"file": ("data.xlsx", content, XLSX)})


def _problems(body, row_number):
    row = next(r for r in body["data"]["rows"] if r["row"] == row_number)
    return [(p["code"], p["column"]) for p in row["problems"]]


PRODUCT_HEADERS = ["sku", "product_name", "price", "barcode", "category", "track_batch", "track_expiry"]
STOCK_HEADERS = ["sku", "quantity", "lot_no", "mfg_date", "expiry_date", "unit_cost",
                 "warehouse_code", "location_code"]


def _import_products(client, headers, rows):
    content = _xlsx(PRODUCT_HEADERS, rows)
    response = _commit(client, headers, "products", content)
    assert response.status_code == 200, response.text
    return response.json()["data"]


# ---------------------------------------------------------------- cell readers


@pytest.mark.parametrize("value,expected", [
    ("31/12/2569", date(2026, 12, 31)),
    ("31/12/2026", date(2026, 12, 31)),
    ("2026-12-31", date(2026, 12, 31)),
    ("2569-12-31", date(2026, 12, 31)),
    ("1.2.2570", date(2027, 2, 1)),
    ("๓๑/๑๒/๒๕๖๙", date(2026, 12, 31)),
    ("29/02/2567", date(2024, 2, 29)),
    (datetime(2569, 12, 31), date(2026, 12, 31)),
    (datetime(2026, 12, 31, 0, 0), date(2026, 12, 31)),
    (date(2026, 1, 2), date(2026, 1, 2)),
    (46022, date(2025, 12, 31)),
    ("2026-12-31 00:00:00", date(2026, 12, 31)),
    (None, None),
    ("  ", None),
])
def test_read_date_accepts_be_ce_text_and_excel_dates(value, expected):
    assert sheets.read_date(value) == expected


@pytest.mark.parametrize("value", ["31/02/2026", "tomorrow", "12/2026", 5, True, 46022.5])
def test_read_date_refuses_non_dates(value):
    with pytest.raises(CellError) as exc:
        sheets.read_date(value)
    assert exc.value.code == "invalid_date"


def test_read_number_rules():
    assert sheets.read_number("1,234.50", places=2, positive=True, max_value=Decimal("1e8")) == Decimal("1234.50")
    assert sheets.read_number(" ฿12 ", places=2, positive=True, max_value=Decimal("1e8")) == Decimal("12.00")
    assert sheets.read_number(0.1 + 0.2, places=2, positive=True, max_value=Decimal("1e8")) == Decimal("0.30")
    assert sheets.read_number(2.125, places=3, positive=True, max_value=Decimal("1e8")) == Decimal("2.125")
    assert sheets.read_number("๑๒.๕", places=3, positive=True, max_value=Decimal("1e8")) == Decimal("12.500")
    assert sheets.read_number(0, places=4, positive=False, max_value=Decimal("1e8")) == Decimal("0")
    assert sheets.read_number(None, places=2, positive=True, max_value=Decimal("1e8")) is None
    cases = [
        (2.125, 2, True, "too_many_decimals"),
        ("1.2345", 3, True, "too_many_decimals"),
        (0, 2, True, "must_be_positive"),
        (-1, 4, False, "must_not_be_negative"),
        ("abc", 2, True, "invalid_number"),
        (True, 2, True, "invalid_number"),
        (float("nan"), 2, True, "invalid_number"),
        ("Infinity", 2, True, "invalid_number"),
        (100000000, 2, True, "too_big"),
    ]
    for value, places, positive, code in cases:
        with pytest.raises(CellError) as exc:
            sheets.read_number(value, places=places, positive=positive, max_value=Decimal("1e8"))
        assert exc.value.code == code, value


def test_read_days_bool_branch_tax_id_and_text():
    assert sheets.read_days(30) == 30
    assert sheets.read_days("0") == 0
    assert sheets.read_days(None) is None
    with pytest.raises(CellError) as exc:
        sheets.read_days(366)
    assert exc.value.code == "out_of_range"
    with pytest.raises(CellError) as exc:
        sheets.read_days(1.5)
    assert exc.value.code == "not_whole_number"
    for value in ("ใช่", "Yes", "y", "TRUE", 1, True, "✓", "x"):
        assert sheets.read_bool(value) is True, value
    for value in ("ไม่ใช่", "No", "n", 0, False, None, "", "-"):
        assert sheets.read_bool(value) is False, value
    with pytest.raises(CellError):
        sheets.read_bool("maybe")
    assert sheets.read_branch(0) == "00000"
    assert sheets.read_branch(12.0) == "00012"
    assert sheets.read_branch("00001") == "00001"
    assert sheets.read_tax_id(105500000000) == "0105500000000"
    assert sheets.read_text(12345.0, 10) == "12345"
    assert sheets.read_text(True, 10) == "TRUE"
    assert sheets.read_text(datetime(2026, 1, 2), 20) == "2026-01-02"
    assert sheets.read_text(datetime(2026, 1, 2, 3, 4), 30) == "2026-01-02 03:04:00"
    assert sheets.read_text(date(2026, 1, 2), 20) == "2026-01-02"
    with pytest.raises(CellError) as exc:
        sheets.read_text("x" * 11, 10)
    assert exc.value.params == {"max": 10}


def test_problem_messages_fill_parameters():
    assert sheets.Problem("duplicate_in_file", "sku", {"row": 4}).as_dict()["message"] == "Same as row 4"
    assert sheets.english_message("unknown_code") == "Invalid value"
    assert sheets.english_message("too_long", {}) == "Longer than {max} characters"


# ---------------------------------------------------------------- templates and file reading


@pytest.mark.parametrize("kind", sheets.KINDS)
@pytest.mark.parametrize("lang", ["th", "en"])
def test_template_headers_read_back_and_have_instructions(kind, lang):
    content = sheets.template_xlsx(kind, lang)
    with pytest.raises(SheetError) as exc:
        sheets.read_rows(kind, content, 5 * 1024 * 1024)
    assert exc.value.problem.code == "no_rows"  # every header was recognised
    wb = load_workbook(io.BytesIO(content))
    assert len(wb.worksheets) == 2
    first = [c.value for c in wb.worksheets[0][1]]
    assert first == [c.header(lang) for c in sheets.LAYOUTS[kind]]
    notes = "\n".join(str(r[0].value or "") for r in wb.worksheets[1].iter_rows())
    assert ("วิธีใช้" if lang == "th" else "How to use") in notes


def test_filled_template_imports_rows_with_excel_row_numbers():
    content = sheets.template_xlsx("customers", "th")
    wb = load_workbook(io.BytesIO(content))
    ws = wb.worksheets[0]
    ws.append(["ลูกค้า ก", None, "021234567"])
    ws.append([None, None])
    ws.append(["ลูกค้า ข"])
    out = io.BytesIO()
    wb.save(out)
    rows = sheets.read_rows("customers", out.getvalue(), 5 * 1024 * 1024)
    assert [(r.number, r.raw["customer_name"]) for r in rows] == [(2, "ลูกค้า ก"), (4, "ลูกค้า ข")]


@pytest.mark.parametrize("content,code", [
    (b"", "empty_file"),
    (b"not a zip at all", "not_xlsx"),
    (b"x" * 101, "too_large"),
])
def test_read_rows_refuses_unreadable_files(content, code):
    with pytest.raises(SheetError) as exc:
        sheets.read_rows("customers", content, 100)
    assert exc.value.problem.code == code


def test_read_rows_refuses_zip_that_is_not_a_workbook():
    buffer = io.BytesIO()
    import zipfile
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("hello.txt", "hi")
    with pytest.raises(SheetError) as exc:
        sheets.read_rows("customers", buffer.getvalue(), 5 * 1024 * 1024)
    assert exc.value.problem.code == "not_xlsx"


def test_read_rows_header_problems():
    def code_for(headers, rows=(["a"],)):
        with pytest.raises(SheetError) as exc:
            sheets.read_rows("products", _xlsx(headers, list(rows)), 5 * 1024 * 1024)
        return exc.value.problem

    missing = code_for(["SKU", "ชื่อสินค้า"])
    assert missing.code == "missing_columns" and missing.params["keys"] == ["price"]
    duplicate = code_for(["sku", "SKU *", "product_name", "price"])
    assert duplicate.code == "duplicate_columns"
    assert code_for([None, None]).code == "no_header"
    assert code_for(["sku", "product_name", "price"], rows=()).code == "no_rows"


def test_read_rows_mixed_language_headers_and_extra_columns():
    content = _xlsx(["SKU *", "ชื่อสินค้า", "PRICE", "Notes"], [["A-1", "Thing", 5, "ignored"]])
    rows = sheets.read_rows("products", content, 5 * 1024 * 1024)
    assert rows[0].raw == {"sku": "A-1", "product_name": "Thing", "price": 5}


def test_read_rows_row_limit(monkeypatch):
    monkeypatch.setattr(sheets, "MAX_ROWS", 3)
    content = _xlsx(["customer_name"], [[f"c{i}"] for i in range(4)])
    with pytest.raises(SheetError) as exc:
        sheets.read_rows("customers", content, 5 * 1024 * 1024)
    assert exc.value.problem.code == "too_many_rows"


def test_read_rows_refuses_large_unzipped_content(monkeypatch):
    monkeypatch.setattr(sheets, "MAX_UNZIPPED_BYTES", 10)
    with pytest.raises(SheetError) as exc:
        sheets.read_rows("customers", _xlsx(["customer_name"], [["a"]]), 5 * 1024 * 1024)
    assert exc.value.problem.code == "too_large"


# ---------------------------------------------------------------- API: access and templates


def test_template_download(client, admin_headers):
    response = client.get("/api/v1/imports/opening_stock/template?lang=en", headers=admin_headers)
    assert response.status_code == 200
    assert response.headers["content-type"] == XLSX
    assert 'filename="ims-import-opening-stock-en.xlsx"' in response.headers["content-disposition"]
    assert response.headers["cache-control"] == "no-store"
    wb = load_workbook(io.BytesIO(response.content))
    assert wb.worksheets[0]["A1"].value == "SKU *"
    th = client.get("/api/v1/imports/customers/template", headers=admin_headers)
    assert load_workbook(io.BytesIO(th.content)).worksheets[0]["A1"].value == "ชื่อลูกค้า *"
    assert client.get("/api/v1/imports/orders/template", headers=admin_headers).status_code == 422


def test_warehouse_users_cannot_import(client, warehouse_headers):
    content = _xlsx(["customer_name"], [["x"]])
    assert client.get("/api/v1/imports/products/template", headers=warehouse_headers).status_code == 403
    assert _preview(client, warehouse_headers, "customers", content).status_code == 403
    assert _commit(client, warehouse_headers, "customers", content).status_code == 403


def test_commit_requires_idempotency_key(client, admin_headers):
    response = client.post("/api/v1/imports/customers/commit", headers=admin_headers,
                           files={"file": ("d.xlsx", _xlsx(["customer_name"], [["x"]]), XLSX)})
    assert response.status_code == 422


def test_preview_reports_file_problem_and_commit_refuses_it(client, admin_headers):
    preview = _preview(client, admin_headers, "customers", b"PK-not-really")
    assert preview.status_code == 200
    data = preview.json()["data"]
    assert data["file_problem"]["code"] == "not_xlsx"
    assert data["can_import"] is False and data["rows"] == []
    commit = _commit(client, admin_headers, "customers", b"PK-not-really")
    assert commit.status_code == 422
    assert commit.json()["message"] == "This is not an Excel .xlsx file"


def test_upload_over_the_size_limit_is_a_file_problem(client, admin_headers, monkeypatch):
    from app.core.config import settings
    monkeypatch.setattr(settings, "max_upload_bytes", 1024)
    content = _xlsx(["customer_name"], [["x" * 50] for _ in range(200)])
    assert len(content) > 1024
    data = _preview(client, admin_headers, "customers", content).json()["data"]
    assert data["file_problem"]["code"] == "too_large"
    assert data["file_problem"]["params"] == {"max_mb": 0}


# ---------------------------------------------------------------- products


def test_products_preview_then_commit_creates_everything(client, admin_headers, db_session):
    uid = _uid()
    category = f"Drinks {uid}"
    rows = [
        [f"P-{uid}-1", "Water 600ml", 12.5, f"885{uid}1", category, None, None],
        [f"P-{uid}-2", "Milk", "45", None, f"  drinks {uid.lower()} ", "ใช่", "ใช่"],
        [f"P-{uid}-3", "Rice", 1000, None, None, "Yes", "No"],
    ]
    content = _xlsx(PRODUCT_HEADERS, rows)
    preview = _preview(client, admin_headers, "products", content)
    assert preview.status_code == 200
    data = preview.json()["data"]
    assert data["can_import"] is True
    assert (data["total_rows"], data["ok_rows"], data["error_rows"]) == (3, 3, 0)
    assert data["summary"] == {"new_categories": [category], "new_units": [], "new_brands": [], "lot_tracked": 2,
                               "expiry_tracked": 1, "with_bigger_units": 0}
    assert data["rows"][0]["values"]["price"] == "12.50"
    # A file made before units, brands, packs and cartons has no such columns and still works.
    assert [c["key"] for c in data["columns"]] == [*PRODUCT_HEADERS[:5], "unit", "brand", *PRODUCT_HEADERS[5:], *(
        f"{unit}{part}" for unit in ("unit1", "unit2") for part in ("", "_factor", "_price", "_barcode"))]
    assert db_session.query(Product).filter(Product.sku.like(f"P-{uid}-%")).count() == 0

    key = f"imp-{uuid4().hex}"
    commit = _commit(client, admin_headers, "products", content, key)
    assert commit.status_code == 200, commit.text
    result = commit.json()["data"]
    assert result["created"] == 3 and result["replayed"] is False
    assert result["import_ref"].startswith("IMP-")
    products = db_session.query(Product).filter(Product.sku.like(f"P-{uid}-%")).order_by(Product.sku).all()
    assert [(p.price, p.track_batch, p.track_expiry, p.stock_qty) for p in products] == [
        (Decimal("12.50"), False, False, 0), (Decimal("45.00"), True, True, 0), (Decimal("1000.00"), True, False, 0)]
    cats = db_session.query(Category).filter(Category.category_name == category).all()
    assert len(cats) == 1
    assert products[0].category_id == products[1].category_id == cats[0].id
    assert products[2].category_id is None
    audits = db_session.query(AuditLog).filter(AuditLog.description.contains(result["import_ref"])).all()
    actions = sorted(a.action for a in audits)
    assert actions == ["CREATE_CATEGORY", "CREATE_PRODUCT", "CREATE_PRODUCT", "CREATE_PRODUCT", "DATA_IMPORT"]

    replay = _commit(client, admin_headers, "products", content, key)
    assert replay.status_code == 200
    assert replay.json()["data"]["replayed"] is True
    assert replay.json()["data"]["import_ref"] == result["import_ref"]
    assert replay.json()["message"] == "Import already completed"
    assert db_session.query(Product).filter(Product.sku.like(f"P-{uid}-%")).count() == 3

    other = _xlsx(PRODUCT_HEADERS, [[f"P-{uid}-9", "Other", 1]])
    assert _commit(client, admin_headers, "products", other, key).status_code == 409
    # The same file under a new key: every SKU now exists, so nothing is saved.
    again = _commit(client, admin_headers, "products", content)
    assert again.status_code == 409
    assert "3 row(s) have problems" in again.json()["message"]


def test_products_one_bad_row_saves_nothing(client, admin_headers, db_session):
    uid = _uid()
    content = _xlsx(PRODUCT_HEADERS, [
        [f"Q-{uid}-1", "Good", 10, None, f"Never {uid}"],
        [f"Q-{uid}-2", "Bad price", 0],
        [f"Q-{uid}-3", "Good too", 5],
    ])
    data = _preview(client, admin_headers, "products", content).json()["data"]
    assert (data["ok_rows"], data["error_rows"], data["can_import"]) == (2, 1, False)
    assert _problems({"data": data}, 3) == [("must_be_positive", "price")]
    bad_row = next(r for r in data["rows"] if r["row"] == 3)
    assert bad_row["values"]["price"] is None and bad_row["typed"] == {"price": "0"}
    commit = _commit(client, admin_headers, "products", content)
    assert commit.status_code == 409
    assert db_session.query(Product).filter(Product.sku.like(f"Q-{uid}-%")).count() == 0
    assert db_session.query(Category).filter(Category.category_name == f"Never {uid}").count() == 0


def test_products_duplicates_and_tracking_rules(client, admin_headers):
    uid = _uid()
    _import_products(client, admin_headers, [[f"D-{uid}-1", "Existing", 1, f"BC{uid}"]])
    content = _xlsx(PRODUCT_HEADERS, [
        [f"d-{uid}-1", "Same SKU other case", 1],
        [f"D-{uid}-2", "New", 1, f"bc{uid}"],
        [f"D-{uid}-3", "First", 1, f"X{uid}"],
        [f"d-{uid}-3 ", "Repeat", 1, f"x{uid}"],
        [f"D-{uid}-4", "Expiry only", 1, None, None, "No", "Yes"],
        [None, None, "abc", None, None, "maybe"],
        [f"D-{uid}-5", "x" * 256, 1],
    ])
    body = _preview(client, admin_headers, "products", content).json()
    assert _problems(body, 2) == [("exists", "sku")]
    assert _problems(body, 3) == [("exists", "barcode")]
    assert _problems(body, 4) == []
    assert _problems(body, 5) == [("duplicate_in_file", "sku"), ("duplicate_in_file", "barcode")]
    row5 = next(r for r in body["data"]["rows"] if r["row"] == 5)
    assert row5["problems"][0]["params"] == {"row": 4}
    assert row5["problems"][0]["message"] == "Same as row 4"
    assert _problems(body, 6) == [("expiry_requires_batch", "track_expiry")]
    assert sorted(_problems(body, 7)) == sorted([
        ("required", "sku"), ("required", "product_name"), ("invalid_number", "price"), ("invalid_bool", "track_batch")])
    assert _problems(body, 8) == [("too_long", "product_name")]


def test_products_preview_lists_only_a_sample_of_ok_rows(client, admin_headers):
    uid = _uid()
    content = _xlsx(PRODUCT_HEADERS, [[f"S-{uid}-{i}", f"Item {i}", 1] for i in range(130)])
    data = _preview(client, admin_headers, "products", content).json()["data"]
    assert data["ok_rows"] == 130 and len(data["rows"]) == 100 and data["rows_truncated"] is True


# ---------------------------------------------------------------- customers and suppliers


def test_customers_import_normalises_tax_data(client, admin_headers, db_session):
    uid = _uid()
    content = _xlsx(
        ["ชื่อลูกค้า *", "โทรศัพท์", "อีเมล", "ที่อยู่", "เลขประจำตัวผู้เสียภาษี", "รหัสสาขา",
         "ที่อยู่สำหรับออกบิล", "เครดิตเทอม (วัน)"],
        [
            [f"บริษัท ก {uid}", 21234567, "Buyer@Example.com", "กรุงเทพฯ", "0-1055-36092-64-1", 0, None, 30],
            [f"Shop {uid}", "0812345678", None, None, None, None, None, None],
        ])
    preview = _preview(client, admin_headers, "customers", content).json()["data"]
    assert preview["can_import"] is True
    assert preview["summary"] == {"with_tax_id": 1, "with_credit_term": 1, "companies": 2, "individuals": 0}
    commit = _commit(client, admin_headers, "customers", content)
    assert commit.status_code == 200, commit.text
    first = db_session.query(Customer).filter(Customer.customer_name == f"บริษัท ก {uid}").one()
    assert (first.phone, first.tax_id, first.branch_code, first.credit_term_days) == (
        "21234567", "0105536092641", "00000", 30)
    assert first.email.lower() == "buyer@example.com"
    second = db_session.query(Customer).filter(Customer.customer_name == f"Shop {uid}").one()
    assert second.tax_id is None and second.credit_term_days is None
    # UI pack 3b: the one-string address from the file becomes the street line of the parts.
    assert (first.address, first.address_line, first.address_province) == ("กรุงเทพฯ", "กรุงเทพฯ", None)
    assert first.billing_address is None and first.billing_address_line is None
    assert second.address is None and second.address_line is None
    # A file without the column makes companies, as before it existed.
    assert (first.customer_type, second.customer_type) == ("JURISTIC", "JURISTIC")


def test_customers_import_companies_and_individuals(client, admin_headers, db_session):
    uid = _uid()
    names = [f"{word} {uid}" for word in ("ก", "ข", "ค", "ง", "จ")]
    content = _xlsx(["ชื่อลูกค้า", "ประเภทลูกค้า", "รหัสสาขา"], [
        [names[0], "นิติบุคคล", "00000"], [names[1], " บุคคลธรรมดา ", None], [names[2], "บริษัท", None],
        [names[3], "INDIVIDUAL", None], [names[4], None, None]])
    preview = _preview(client, admin_headers, "customers", content).json()["data"]
    assert preview["can_import"] is True
    assert (preview["summary"]["companies"], preview["summary"]["individuals"]) == (3, 2)
    assert [row["values"]["customer_type"] for row in preview["rows"]] == [
        "JURISTIC", "INDIVIDUAL", "JURISTIC", "INDIVIDUAL", "JURISTIC"]
    assert _commit(client, admin_headers, "customers", content).status_code == 200
    saved = dict(db_session.query(Customer.customer_name, Customer.customer_type)
                 .filter(Customer.customer_name.in_(names)).all())
    assert [saved[name] for name in names] == ["JURISTIC", "INDIVIDUAL", "JURISTIC", "INDIVIDUAL", "JURISTIC"]

    bad = _xlsx(["customer_name", "customer_type", "branch_code"], [
        [f"ฉ {uid}", "ร้านค้า", None], [f"ช {uid}", "บุคคล", "00000"]])
    body = _preview(client, admin_headers, "customers", bad).json()
    assert _problems(body, 2) == [("invalid_customer_type", "customer_type")]
    refused = next(row for row in body["data"]["rows"] if row["row"] == 2)
    assert refused["values"]["customer_type"] is None and refused["typed"] == {"customer_type": "ร้านค้า"}
    assert _problems(body, 3) == [("branch_for_company", "branch_code")]


@pytest.mark.parametrize("lang,words", [("th", "นิติบุคคล,บุคคลธรรมดา"), ("en", "Company,Individual")])
def test_customer_template_offers_the_types(lang, words):
    ws = load_workbook(io.BytesIO(sheets.template_xlsx("customers", lang))).worksheets[0]
    assert [dv.formula1 for dv in ws.data_validations.dataValidation] == [f'"{words}"']
    for word in words.split(","):
        sheets.read_customer_type(word)


ADDRESS_HEADERS = ["เลขที่", "หมู่ที่", "ชั้น", "ห้อง", "อาคาร / หมู่บ้าน", "ตรอก / ซอย", "ถนน",
                   "รายละเอียดที่อยู่เพิ่มเติม", "ตำบล / แขวง", "อำเภอ / เขต", "จังหวัด", "รหัสไปรษณีย์"]


def test_customers_import_separate_address_columns(client, admin_headers, db_session):
    """Separate columns are saved as the address form saves them, and print the same way."""
    uid = _uid()
    content = _xlsx(
        ["ชื่อลูกค้า *", *ADDRESS_HEADERS, "House no. (billing)", "Road (billing)", "billing_address_province",
         "Postal code (billing)"],
        [
            [f"แยกช่อง {uid}", "99/9", None, 12, 1203.0, "อาคารตัวอย่าง", "สุขุมวิท 21", "ถนนสุขุมวิท", None,
             "คลองเตยเหนือ", "วัฒนา", "กรุงเทพมหานคร", "๑๐๑๑๐", "7", "เจริญเมือง", "เชียงใหม่", 50000],
            [f"บางช่อง {uid}", "1", 3, None, None, None, None, None, "ใกล้\nตลาด", None, None, "เชียงใหม่", 50100],
        ])
    preview = _preview(client, admin_headers, "customers", content).json()["data"]
    assert preview["can_import"] is True, preview["rows"]
    printed = ("99/9 อาคารตัวอย่าง ชั้น 12 ห้อง 1203 ซอยสุขุมวิท 21 ถนนสุขุมวิท "
               "แขวงคลองเตยเหนือ เขตวัฒนา กรุงเทพมหานคร 10110")
    assert preview["rows"][0]["values"]["address"] == printed
    assert preview["rows"][0]["values"]["billing_address"] == "7 ถนนเจริญเมือง จังหวัดเชียงใหม่ 50000"
    assert {c["key"]: c["part_of"] for c in preview["columns"]}["address_soi"] == "address"
    assert _commit(client, admin_headers, "customers", content).status_code == 200
    first = db_session.query(Customer).filter(Customer.customer_name == f"แยกช่อง {uid}").one()
    assert first.address == printed
    assert (first.address_house_no, first.address_floor, first.address_room, first.address_road,
            first.address_postal_code, first.address_line) == ("99/9", "12", "1203", "ถนนสุขุมวิท", "10110", None)
    assert (first.billing_address_road, first.billing_address_postal_code) == ("เจริญเมือง", "50000")
    # The customer page reads and saves the same parts.
    shown = client.get(f"/api/v1/customers/{first.id}", headers=admin_headers).json()["data"]
    saved = client.put(f"/api/v1/customers/{first.id}", headers=admin_headers,
                       json={"address_parts": shown["address_parts"]}).json()["data"]
    assert saved["address"] == printed
    second = db_session.query(Customer).filter(Customer.customer_name == f"บางช่อง {uid}").one()
    assert second.address == "1 หมู่ที่ 3 ใกล้ ตลาด จังหวัดเชียงใหม่ 50100"
    assert second.billing_address is None and second.billing_address_line is None


def test_separate_address_columns_problems(client, admin_headers):
    uid = _uid()
    content = _xlsx(["supplier_name", "address", "address_house_no", "address_road", "address_postal_code", "tax_id"], [
        [f"Twice {uid}", "99 Road", "99"],
        [f"Date {uid}", None, date(2026, 3, 12)],
        [f"Postal {uid}", None, "1", None, "1011"],
        [f"Long {uid}", None, "1", "x" * 101],
        [f"Tax {uid}", None, "1", "Sukhumvit", 10110, "123"],
        [f"Fine {uid}", "one text"],
    ])
    body = _preview(client, admin_headers, "suppliers", content).json()
    assert _problems(body, 2) == [("address_twice", "address")]
    assert _problems(body, 3) == [("became_date", "address_house_no")]
    assert _problems(body, 4) == [("invalid_postal_code", "address_postal_code")]
    assert _problems(body, 5) == [("too_long", "address_road")]
    assert _problems(body, 6) == [("invalid_tax_id", "tax_id")]
    rows = {r["row"]: r for r in body["data"]["rows"]}
    assert rows[4]["typed"]["address_postal_code"] == "1011"
    assert rows[6]["values"]["address"] == "1 Sukhumvit Rd. 10110"  # shown even when another cell is wrong
    assert rows[7]["ok"] is True


def test_separate_address_that_prints_too_long(client, admin_headers):
    parts = {"address_building": 150, "address_soi": 100, "address_road": 100, "address_line": 200}
    content = _xlsx(["supplier_name", *parts], [[f"Long {_uid()}", *("ก" * n for n in parts.values())]])
    body = _preview(client, admin_headers, "suppliers", content).json()
    assert _problems(body, 2) == [("too_long", "address")]


def test_customers_duplicates_and_invalid_tax_data(client, admin_headers):
    uid = _uid()
    assert client.post("/api/v1/customers", headers=admin_headers,
                       json={"customer_name": f"Acme {uid}"}).status_code in (200, 201)
    content = _xlsx(["customer_name", "email", "tax_id", "branch_code", "credit_term_days"], [
        [f"  ACME   {uid.lower()} "],
        [f"New {uid}", "not-an-email"],
        [f"New2 {uid}", None, "1234567890123"],
        [f"New3 {uid}", None, None, "12"],
        [f"new2 {uid}", None, None, None, 400],
    ])
    body = _preview(client, admin_headers, "customers", content).json()
    assert _problems(body, 2) == [("exists", "customer_name")]
    assert _problems(body, 3) == [("invalid_email", "email")]
    assert _problems(body, 4) == [("invalid_tax_id", "tax_id")]
    assert _problems(body, 5) == [("invalid_branch_code", "branch_code")]
    assert _problems(body, 6) == [("out_of_range", "credit_term_days"), ("duplicate_in_file", "customer_name")]


def test_suppliers_import(client, admin_headers, db_session):
    uid = _uid()
    content = _xlsx(["supplier_name", "contact_name", "phone", "email", "address", "tax_id", "branch_code",
                     "credit_term_days"],
                    [[f"Supplier {uid}", "Somchai", "0812345678", "s@example.com", "BKK", None, "00001", 45]])
    commit = _commit(client, admin_headers, "suppliers", content)
    assert commit.status_code == 200, commit.text
    supplier = db_session.query(Supplier).filter(Supplier.supplier_name == f"Supplier {uid}").one()
    assert (supplier.contact_name, supplier.branch_code, supplier.credit_term_days) == ("Somchai", "00001", 45)
    assert (supplier.address, supplier.address_line) == ("BKK", "BKK")  # UI pack 3b
    dup = _preview(client, admin_headers, "suppliers", content).json()
    assert _problems(dup, 2) == [("exists", "supplier_name")]
    audit = db_session.query(AuditLog).filter(
        AuditLog.action == "DATA_IMPORT", AuditLog.description.contains(commit.json()["data"]["import_ref"])).one()
    assert audit.table_name == "suppliers"
    assert "imported 1 suppliers row(s)" in audit.description


# ---------------------------------------------------------------- opening stock


def test_opening_stock_writes_balances_lots_cost_and_ledger(client, admin_headers, db_session):
    uid = _uid()
    _import_products(client, admin_headers, [
        [f"OS-{uid}-A", "Plain", 10],
        [f"OS-{uid}-B", "Lotted", 20, None, None, "Yes", "Yes"],
        [f"OS-{uid}-C", "Lot no expiry", 20, None, None, "Yes", "No"],
    ])
    content = _xlsx(STOCK_HEADERS, [
        [f"OS-{uid}-A", 10, None, None, None, 5],
        [f"OS-{uid}-B", 4, "L-NEW", "01/06/2569", "01/06/2570", 7.25],
        [f"OS-{uid}-B", 6.5, "L-OLD", "2025-01-01", "2026-03-01", None],
        [f"os-{uid}-c", 3, "C1", None, None, 2],
    ])
    preview = _preview(client, admin_headers, "opening_stock", content).json()["data"]
    assert preview["can_import"] is True, preview["rows"]
    assert preview["summary"] == {"products": 3, "lots": 3, "rows_with_cost": 3, "total_value": "85.00"}
    commit = _commit(client, admin_headers, "opening_stock", content)
    assert commit.status_code == 200, commit.text
    ref = commit.json()["data"]["import_ref"]

    db_session.expire_all()
    a, b, c = (db_session.query(Product).filter(Product.sku == f"OS-{uid}-{x}").one() for x in "ABC")
    assert (a.stock_qty, b.stock_qty, c.stock_qty) == (Decimal("10.000"), Decimal("10.500"), Decimal("3.000"))
    assert a.average_cost == Decimal("5.0000") and b.average_cost is None
    main = db_session.query(Warehouse).filter(Warehouse.warehouse_code == "MAIN").one()
    balance = db_session.query(StockBalance).filter(StockBalance.product_id == a.id).one()
    assert (balance.warehouse_id, balance.batch_id, balance.on_hand_qty, balance.reserved_qty) == (
        main.id, None, Decimal("10.000"), Decimal("0"))
    lots = StockRepository(db_session).get_fifo_batches(b.id)
    assert [(x.lot_no, x.quantity, x.unit_cost, x.mfg_date, x.expiry_date) for x in lots] == [
        ("L-NEW", Decimal("4.000"), Decimal("7.2500"), date(2026, 6, 1), date(2027, 6, 1)),
        ("L-OLD", Decimal("6.500"), None, date(2025, 1, 1), date(2026, 3, 1)),
    ]  # FIFO follows the file order
    c_lot = db_session.query(ProductBatch).filter(ProductBatch.product_id == c.id).one()
    assert (c_lot.lot_no, c_lot.mfg_date, c_lot.unit_cost) == ("C1", None, Decimal("2.0000"))

    movements = db_session.query(InventoryMovement).filter(InventoryMovement.reference_number == ref).order_by(
        InventoryMovement.id).all()
    assert [(m.product_id, m.movement_type, m.quantity, m.balance_before, m.balance_after) for m in movements] == [
        (a.id, "STOCK_IN", Decimal("10.000"), Decimal("0"), Decimal("10.000")),
        (b.id, "BATCH_IN", Decimal("4.000"), Decimal("0"), Decimal("4.000")),
        (b.id, "BATCH_IN", Decimal("6.500"), Decimal("0"), Decimal("6.500")),
        (c.id, "BATCH_IN", Decimal("3.000"), Decimal("0"), Decimal("3.000")),
    ]
    assert all(m.reference_type == "STOCK_TRANSACTION" for m in movements)
    txns = db_session.query(StockTransaction).filter(StockTransaction.id.in_([m.reference_id for m in movements])).all()
    assert sorted(t.transaction_type for t in txns) == ["IN", "IN_BATCH", "IN_BATCH", "IN_BATCH"]
    assert all(t.remark.startswith(f"Opening balance {ref}") for t in txns)
    opening = db_session.query(AuditLog).filter(AuditLog.action == "OPENING_STOCK",
                                                AuditLog.description.startswith(ref)).count()
    assert opening == 4

    # FIFO stock-out takes the first lot in the file first.
    out = client.post("/api/v1/stock/out-fifo", headers=admin_headers, json={"product_id": b.id, "quantity": 1})
    assert out.status_code == 200, out.text
    db_session.expire_all()
    assert [x.quantity for x in StockRepository(db_session).get_fifo_batches(b.id)] == [
        Decimal("3.000"), Decimal("6.500")]

    # Opening stock is one-time: the products now have history.
    again = _preview(client, admin_headers, "opening_stock", content).json()
    assert _problems(again, 2) == [("product_has_stock", "sku")]


def test_opening_stock_average_cost_over_two_locations(client, admin_headers, db_session):
    uid = _uid()
    main = db_session.query(Warehouse).filter(Warehouse.warehouse_code == "MAIN").one()
    shelf = WarehouseLocation(warehouse_id=main.id, location_code=f"SH-{uid}", location_name="Shelf",
                              location_type="STORAGE", is_active=True)
    db_session.add(shelf)
    db_session.commit()
    _import_products(client, admin_headers, [[f"AV-{uid}", "Averaged", 10]])
    content = _xlsx(STOCK_HEADERS, [
        [f"AV-{uid}", 10, None, None, None, 4],
        [f"AV-{uid}", 30, None, None, None, 8, "main", f"sh-{uid.lower()}"],
    ])
    assert _commit(client, admin_headers, "opening_stock", content).status_code == 200
    db_session.expire_all()
    product = db_session.query(Product).filter(Product.sku == f"AV-{uid}").one()
    assert product.stock_qty == Decimal("40.000")
    assert product.average_cost == Decimal("7.0000")
    balances = db_session.query(StockBalance).filter(StockBalance.product_id == product.id).all()
    assert sorted((b.location_id, b.on_hand_qty) for b in balances) == sorted([
        (db_session.query(WarehouseLocation).filter_by(warehouse_id=main.id, location_code="DEFAULT").one().id,
         Decimal("10.000")),
        (shelf.id, Decimal("30.000")),
    ])


def test_opening_stock_refusals(client, admin_headers, db_session):
    uid = _uid()
    _import_products(client, admin_headers, [
        [f"R-{uid}-PLAIN", "Plain", 10],
        [f"R-{uid}-LOT", "Lot", 10, None, None, "Yes", "No"],
        [f"R-{uid}-EXP", "Expiry", 10, None, None, "Yes", "Yes"],
        [f"R-{uid}-OFF", "Turned off", 10],
        [f"R-{uid}-USED", "Used", 10],
    ])
    off = db_session.query(Product).filter(Product.sku == f"R-{uid}-OFF").one()
    off.is_active = False
    db_session.commit()
    used = db_session.query(Product).filter(Product.sku == f"R-{uid}-USED").one()
    assert client.post("/api/v1/stock/in", headers=admin_headers,
                       json={"product_id": used.id, "quantity": 1}).status_code == 200
    content = _xlsx(STOCK_HEADERS, [
        [f"R-{uid}-NOPE", 1],                                            # 2
        [f"R-{uid}-OFF", 1],                                             # 3
        [f"R-{uid}-USED", 1],                                            # 4
        [f"R-{uid}-PLAIN", 1, "L1", "01/01/2026", "01/01/2027"],        # 5
        [f"R-{uid}-LOT", 1],                                             # 6
        [f"R-{uid}-LOT", 1, "L1", "01/01/2026"],                         # 7
        [f"R-{uid}-EXP", 1, "E1", None, "01/01/2027"],                   # 8
        [f"R-{uid}-EXP", 1, "E2", "01/01/2027", "01/01/2027"],           # 9
        [f"R-{uid}-LOT", 1, "L2", None, None, None, "MAIN"],             # 10
        [f"R-{uid}-LOT", 1, "L3", None, None, None, "NOWHERE", "X"],     # 11
        [f"R-{uid}-LOT", 1, "L4", None, None, None, "MAIN", "NOPE"],     # 12
        [f"R-{uid}-LOT", 1, "L5", None, None, None, "__TRANSIT__", "__TRANSIT__"],  # 13
        [f"R-{uid}-LOT", 1, "L6"],                                       # 14
        [f"R-{uid}-LOT", 2, "l6"],                                       # 15
        [f"R-{uid}-PLAIN", 1],                                           # 16
        [f"R-{uid}-PLAIN", 1, None, None, None, None, "MAIN", "DEFAULT"],  # 17
        [f"R-{uid}-PLAIN", 0, None, None, None, -1],                     # 18
    ])
    body = _preview(client, admin_headers, "opening_stock", content).json()
    assert body["data"]["can_import"] is False
    expected = {
        2: [("product_not_found", "sku")],
        3: [("product_inactive", "sku")],
        4: [("product_has_stock", "sku")],
        5: [("lot_not_allowed", "lot_no"), ("lot_not_allowed", "mfg_date"), ("lot_not_allowed", "expiry_date")],
        6: [("lot_required", "lot_no")],
        7: [("dates_pair", "expiry_date")],
        8: [("dates_required", "mfg_date")],
        9: [("expiry_before_mfg", "expiry_date")],
        10: [("location_pair", "location_code")],
        11: [("warehouse_not_found", "warehouse_code")],
        12: [("location_not_found", "location_code")],
        13: [("storage_not_usable", "warehouse_code")],
        14: [],
        15: [("duplicate_in_file", "lot_no")],
        16: [("duplicate_in_file", "sku")],  # same product and place as row 5
        17: [("duplicate_in_file", "sku")],  # MAIN/DEFAULT is the default place
        18: [("must_be_positive", "quantity"), ("must_not_be_negative", "unit_cost"), ("duplicate_in_file", "sku")],
    }
    for row, problems in expected.items():
        assert _problems(body, row) == problems, row
    assert _commit(client, admin_headers, "opening_stock", content).status_code == 409
    db_session.expire_all()
    lot_product = db_session.query(Product).filter(Product.sku == f"R-{uid}-LOT").one()
    assert db_session.query(ProductBatch).filter(ProductBatch.product_id == lot_product.id).count() == 0
    assert db_session.query(InventoryMovement).filter(InventoryMovement.product_id == lot_product.id).count() == 0


def test_opening_stock_without_default_storage(client, admin_headers, db_session, monkeypatch):
    uid = _uid()
    _import_products(client, admin_headers, [[f"ND-{uid}", "No default", 10]])
    from app.services import data_import_service

    real = data_import_service._code_key
    monkeypatch.setattr(data_import_service, "_code_key",
                        lambda text: "renamed-main" if real(text) == "main" else real(text))
    body = _preview(client, admin_headers, "opening_stock", _xlsx(STOCK_HEADERS, [[f"ND-{uid}", 1]])).json()
    assert _problems(body, 2) == [("warehouse_not_found", "warehouse_code")]


def test_commit_turns_a_lost_race_into_409(client, admin_headers, db_session, monkeypatch):
    from sqlalchemy.exc import IntegrityError

    from app.services import data_import_service

    def boom(*_args, **_kwargs):
        raise IntegrityError("insert", {}, Exception("duplicate key"))

    monkeypatch.setattr(data_import_service, "_write_parties", boom)
    uid = _uid()
    response = _commit(client, admin_headers, "customers", _xlsx(["customer_name"], [[f"Race {uid}"]]))
    assert response.status_code == 409
    assert response.json()["message"].startswith("The data changed while importing")
    assert db_session.query(Customer).filter(Customer.customer_name == f"Race {uid}").count() == 0


def test_lot_taken_between_check_and_write_is_409(client, admin_headers, db_session, monkeypatch):
    from app.repositories.batch_repository import BatchRepository

    uid = _uid()
    _import_products(client, admin_headers, [[f"LR-{uid}", "Lot race", 10, None, None, "Yes"]])
    monkeypatch.setattr(BatchRepository, "create_if_lot_not_exists", lambda self, batch: None)
    response = _commit(client, admin_headers, "opening_stock", _xlsx(STOCK_HEADERS, [[f"LR-{uid}", 1, "L1"]]))
    assert response.status_code == 409
    assert "lot" in response.json()["message"].lower()
