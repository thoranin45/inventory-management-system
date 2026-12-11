from app.core.dependencies import require_warehouse
from fastapi import APIRouter, Depends, HTTPException

from sqlalchemy.orm import Session

from reportlab.platypus import (
    SimpleDocTemplate,
    Spacer,
    Image
)

import os
from xml.sax.saxutils import escape

from starlette.background import BackgroundTask
from starlette.responses import FileResponse

from app.core.pdf_fonts import doc_paragraph, thai_style
from app.core.safe_paths import resolve_within
from app.database import get_db
from app.models import Product

router = APIRouter(dependencies=[Depends(require_warehouse)],
    prefix="/labels",
    tags=["Labels"]
)

_BARCODE_DIR = "app/static/barcodes"
_QRCODE_DIR = "app/static/qrcodes"
_LABEL_DIR = "app/static/labels"


def _cleanup(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass


@router.get("/product/{product_id}")
def generate_product_label(
    product_id: int,
    db: Session = Depends(get_db)
):

    product = db.query(Product).filter(
        Product.id == product_id
    ).first()

    if not product:
        raise HTTPException(
            status_code=404,
            detail="Product not found"
        )

    # All generated-file names come from the numeric id, never sku/barcode.
    barcode_file = str(resolve_within(_BARCODE_DIR, f"product_{product.id}.png"))
    qr_file = str(resolve_within(_QRCODE_DIR, f"product_{product.id}_qr.png"))

    # Phase 8: self-heal missing code images so the label never renders text-only.
    if product.barcode and not os.path.exists(barcode_file):
        try:
            import barcode as _bc
            from barcode.writer import ImageWriter

            os.makedirs(_BARCODE_DIR, exist_ok=True)
            _bc.get("code128", product.barcode, writer=ImageWriter()).save(
                str(resolve_within(_BARCODE_DIR, f"product_{product.id}"))
            )
        except Exception:
            pass
    if not os.path.exists(qr_file):
        try:
            import json as _json
            import qrcode as _qr

            os.makedirs(_QRCODE_DIR, exist_ok=True)
            _qr.make(_json.dumps({
                "product_id": product.id, "sku": product.sku,
                "barcode": product.barcode, "product_name": product.product_name,
            })).save(qr_file)
        except Exception:
            pass

    os.makedirs(_LABEL_DIR, exist_ok=True)

    # Unique per request: two concurrent label builds never share a file.
    pdf_file = str(
        resolve_within(_LABEL_DIR, f"product_{product.id}_{os.getpid()}_{os.urandom(4).hex()}.pdf")
    )

    doc = SimpleDocTemplate(pdf_file)

    # UI pack 2: the document fonts (Sarabun + Inter, shaped), so a Thai
    # product name prints instead of empty boxes; text is escaped, so a name
    # with "&" or "<" is printed as typed rather than read as markup.
    title_style = thai_style("label-title", bold=True, fontSize=18, leading=24, alignment=1, spaceAfter=6)
    body_style = thai_style("label-body", fontSize=11, leading=15)

    elements = []

    elements.append(doc_paragraph(escape(str(product.product_name)), title_style))

    elements.append(doc_paragraph(escape(f"SKU : {product.sku}"), body_style))

    elements.append(doc_paragraph(escape(f"Barcode : {product.barcode}"), body_style))

    elements.append(
        Spacer(1, 10)
    )

    if os.path.exists(barcode_file):
        elements.append(
            Image(
                barcode_file,
                width=250,
                height=60
            )
        )

    elements.append(
        Spacer(1, 10)
    )

    if os.path.exists(qr_file):
        elements.append(
            Image(
                qr_file,
                width=120,
                height=120
            )
        )

    doc.build(elements)

    return FileResponse(
        pdf_file,
        media_type="application/pdf",
        filename=f"product_{product.id}_label.pdf",
        background=BackgroundTask(_cleanup, pdf_file),
    )
