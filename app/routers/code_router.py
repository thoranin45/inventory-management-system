from app.core.dependencies import require_warehouse
from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Product
from app.services import product_codes

router = APIRouter(dependencies=[Depends(require_warehouse)], prefix="/codes", tags=["Codes"])


def _active_product(db: Session, product_id: int) -> Product:
    product = db.query(Product).filter(
        Product.id == product_id,
        Product.is_active == True
    ).first()
    if product is None:
        raise HTTPException(status_code=404, detail="Product not found")
    return product


def _png(picture, filename: str) -> Response:
    return Response(picture.getvalue(), media_type="image/png",
                    headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@router.get("/products/{product_id}/barcode")
def generate_barcode(
    product_id: int,
    db: Session = Depends(get_db)
):
    product = _active_product(db, product_id)
    if not product.barcode:
        raise HTTPException(status_code=404, detail="Product has no barcode")
    return _png(product_codes.barcode_png(product), f"product_{product.id}_barcode.png")


@router.get("/products/{product_id}/qrcode")
def generate_qrcode(
    product_id: int,
    db: Session = Depends(get_db)
):
    product = _active_product(db, product_id)
    return _png(product_codes.qr_png(product), f"product_{product.id}_qr.png")
