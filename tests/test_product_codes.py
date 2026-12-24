"""The bar code and the QR of a product say the same thing, so a scan of either finds the product."""
import io
from uuid import uuid4

import zxingcpp
from PIL import Image

API = "/api/v1"


def _product(client, headers, **fields) -> dict:
    tag = uuid4().hex[:10].upper()
    body = {"sku": f"QR-{tag}", "product_name": f"แก้ว {tag}", "price": "10.00", **fields}
    response = client.post(f"{API}/products", headers=headers, json=body)
    assert response.status_code in {200, 201}, response.text
    return response.json()["data"]


def _read(client, headers, product: dict, kind: str) -> str:
    response = client.get(f"{API}/codes/products/{product['id']}/{kind}", headers=headers)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "image/png"
    [code] = zxingcpp.read_barcodes(Image.open(io.BytesIO(response.content)))
    return code.text


def test_both_codes_hold_the_bar_code_and_a_scan_finds_the_product(client, admin_headers):
    product = _product(client, admin_headers, barcode=f"885{uuid4().int % 10**10:010d}")
    assert _read(client, admin_headers, product, "barcode") == product["barcode"]
    scanned = _read(client, admin_headers, product, "qrcode")
    assert scanned == product["barcode"]
    found = client.get(f"{API}/counter-sales/products", params={"search": scanned}, headers=admin_headers).json()["data"]
    assert found["scanned"] is True and [p["id"] for p in found["products"]] == [product["id"]]


def test_the_codes_follow_a_changed_bar_code(client, admin_headers):
    product = _product(client, admin_headers, barcode=f"A{uuid4().hex[:10].upper()}")
    assert _read(client, admin_headers, product, "qrcode") == product["barcode"]
    changed = f"B{uuid4().hex[:10].upper()}"
    response = client.put(f"{API}/products/{product['id']}", headers=admin_headers, json={
        **{k: product[k] for k in ("sku", "product_name", "price")}, "barcode": changed})
    assert response.status_code == 200, response.text
    assert {_read(client, admin_headers, product, kind) for kind in ("barcode", "qrcode")} == {changed}


def test_without_a_bar_code_the_qr_has_the_sku(client, admin_headers):
    product = _product(client, admin_headers)
    assert client.get(f"{API}/codes/products/{product['id']}/barcode", headers=admin_headers).status_code == 404
    assert _read(client, admin_headers, product, "qrcode") == product["sku"]
    label = client.get(f"{API}/labels/product/{product['id']}", headers=admin_headers)
    assert label.status_code == 200 and label.content.startswith(b"%PDF")


def test_a_label_prints_when_the_bar_code_cannot_be_drawn(client, admin_headers):
    product = _product(client, admin_headers, barcode=f"ก{uuid4().hex[:8]}")
    label = client.get(f"{API}/labels/product/{product['id']}", headers=admin_headers)
    assert label.status_code == 200 and label.content.startswith(b"%PDF")
