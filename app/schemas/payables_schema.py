"""F4b: request bodies for /api/v1/supplier-bills and /api/v1/payment-vouchers.

Clients never send totals; the server adds up the lines and allocations.
"""
from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.product_schema import LineUnitInput

MAX_LINES = 200
MAX_BILLS = 100


class BillLineInput(LineUnitInput):
    model_config = ConfigDict(extra="forbid")

    purchase_order_item_id: int | None = Field(default=None, gt=0)
    product_id: int | None = Field(default=None, gt=0)
    # What a free line is a cost of; without it the BILL_EXPENSE posting rule decides.
    expense_account_id: int | None = Field(default=None, gt=0)
    description: str | None = Field(default=None, max_length=300)
    quantity: Decimal = Field(..., gt=0, max_digits=18, decimal_places=3)
    unit_price: Decimal = Field(..., ge=0, max_digits=14, decimal_places=2)

    @model_validator(mode="after")
    def _describe(self):
        self.description = (self.description or "").strip() or None
        if self.purchase_order_item_id is None and self.product_id is None and self.description is None:
            raise ValueError("A line without a purchase order line needs a product or a description")
        if self.expense_account_id is not None and (self.purchase_order_item_id or self.product_id):
            raise ValueError("Only a line without a product can have an expense account")
        if self.unit_id is not None and not (self.purchase_order_item_id or self.product_id):
            raise ValueError("Only a product line can have a unit")
        return self


class SupplierBillInput(BaseModel):
    """Create (POST) or fully replace (PUT) a draft supplier bill."""

    model_config = ConfigDict(extra="forbid")

    supplier_id: int = Field(..., gt=0)
    purchase_order_id: int | None = Field(default=None, gt=0)
    supplier_invoice_no: str | None = Field(default=None, max_length=50)
    supplier_invoice_date: date | None = None
    credit_days: int | None = Field(default=None, ge=0, le=365)
    discount_amount: Decimal = Field(default=Decimal("0"), ge=0, max_digits=14, decimal_places=2)
    vat_amount: Decimal = Field(default=Decimal("0"), ge=0, max_digits=14, decimal_places=2)
    notes: str | None = Field(default=None, max_length=2000)
    items: list[BillLineInput] = Field(..., min_length=1, max_length=MAX_LINES)

    @model_validator(mode="after")
    def _check(self):
        self.supplier_invoice_no = (self.supplier_invoice_no or "").strip() or None
        po_lines = [i.purchase_order_item_id for i in self.items if i.purchase_order_item_id is not None]
        if po_lines and self.purchase_order_id is None:
            raise ValueError("Lines from a purchase order need purchase_order_id")
        if len(po_lines) != len(set(po_lines)):
            raise ValueError("Each purchase order line can appear only once on a bill")
        return self


class VoucherAllocationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    supplier_bill_id: int = Field(..., gt=0)
    amount: Decimal = Field(..., ge=0, max_digits=14, decimal_places=2)
    wht_amount: Decimal = Field(default=Decimal("0"), ge=0, max_digits=14, decimal_places=2)
    wht_certificate_no: str | None = Field(default=None, max_length=50)

    @model_validator(mode="after")
    def _positive(self):
        if self.amount + self.wht_amount <= 0:
            raise ValueError("Each bill needs an amount above 0")
        self.wht_certificate_no = (self.wht_certificate_no or "").strip() or None
        return self


class PaymentVoucherInput(BaseModel):
    """Record (and issue) a payment voucher. ``client_request_id`` makes a retry return the same voucher."""

    model_config = ConfigDict(extra="forbid")

    supplier_id: int = Field(..., gt=0)
    paid_date: date | None = None
    method: Literal["CASH", "TRANSFER", "CHEQUE", "OTHER"]
    reference: str | None = Field(default=None, max_length=100)
    notes: str | None = Field(default=None, max_length=2000)
    client_request_id: str | None = Field(default=None, min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    allocations: list[VoucherAllocationInput] = Field(..., min_length=1, max_length=MAX_BILLS)
    # The bank transaction this money is; both are saved together or not at all.
    bank_transaction_id: int | None = Field(default=None, gt=0)

    @model_validator(mode="after")
    def _unique(self):
        ids = [a.supplier_bill_id for a in self.allocations]
        if len(ids) != len(set(ids)):
            raise ValueError("Each bill can appear only once on a payment voucher")
        self.reference = (self.reference or "").strip() or None
        return self
