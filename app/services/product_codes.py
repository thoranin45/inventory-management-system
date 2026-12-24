"""The pictures of a product's codes, as PNG: the bar code and the QR on its label.

Both say the same thing, the product's bar code, so a scan finds the product
whichever of the two the scanner reads. A product without a bar code has its SKU
in the QR.
"""
from io import BytesIO

import barcode
import qrcode
from barcode.writer import ImageWriter

from app.models import Product


def barcode_png(product: Product) -> BytesIO:
    picture = BytesIO()
    barcode.get("code128", product.barcode, writer=ImageWriter()).write(picture)
    picture.seek(0)
    return picture


def qr_png(product: Product) -> BytesIO:
    picture = BytesIO()
    qrcode.make(product.barcode or product.sku).save(picture)
    picture.seek(0)
    return picture
