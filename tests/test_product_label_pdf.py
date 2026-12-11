"""UI pack 2: the product label PDF prints Thai names in the document fonts."""
from uuid import uuid4


def _product(client, headers, name: str) -> dict:
    tag = uuid4().hex[:10].upper()
    body = {"sku": f"LBL-{tag}", "barcode": f"885{tag[:9]}", "product_name": name, "price": "10.00"}
    response = client.post("/api/v1/products", headers=headers, json=body)
    assert response.status_code in {200, 201}, response.text
    return response.json()["data"]


def test_label_embeds_sarabun_and_inter_for_a_thai_name(client, admin_headers):
    product = _product(client, admin_headers, "น้ำดื่มตราช้าง 600 มล.")
    response = client.get(f"/api/v1/labels/product/{product['id']}", headers=admin_headers)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/pdf"
    assert response.content.startswith(b"%PDF")
    # before UI pack 2 the label used Helvetica, which has no Thai glyphs
    assert b"Sarabun" in response.content
    assert b"Inter" in response.content  # SKU and barcode text


def test_label_prints_markup_characters_as_text(client, admin_headers):
    # "&" and "<" in a name were read as paragraph markup and broke the label
    product = _product(client, admin_headers, "ชุดของขวัญ A&B <ใหม่>")
    response = client.get(f"/api/v1/labels/product/{product['id']}", headers=admin_headers)
    assert response.status_code == 200, response.text
    assert response.content.startswith(b"%PDF")
