from sqlalchemy.orm import Session, selectinload
from sqlalchemy import or_

from app.models import Product, ProductBatch, ProductUnitConversion, StockBalance, InventoryMovement, StockTransaction, SalesOrderBatchAllocation, SalesOrderItem
from app.repositories.base_repository import BaseRepository


class ProductRepository(BaseRepository):
    def has_inventory_evidence(self, product_id: int) -> bool:
        return any(
            self.db.query(model.id).filter(model.product_id == product_id).first() is not None
            for model in (ProductBatch, StockBalance, InventoryMovement, StockTransaction,
                          SalesOrderBatchAllocation, SalesOrderItem)
        )

    def __init__(self, db: Session):
        super().__init__(
            db,
            Product
        )

    def get_by_id(self, product_id: int):
        return self.get_active_by_id(product_id)

    def get_by_id_for_update(
        self,
        product_id: int,
    ) -> Product | None:
        return (
            self.db.query(Product)
            .filter(
                Product.id == product_id,
                Product.is_active.is_(True),
            )
            .with_for_update()
            .first()
        )

    def get_by_sku(self, sku: str):
        return self.db.query(Product).filter(
            Product.sku == sku
        ).first()

    def get_by_barcode(self, barcode: str):
        return self.db.query(Product).filter(
            Product.barcode == barcode
        ).first()

    def unit_with_barcode(self, barcode: str) -> ProductUnitConversion | None:
        return self.db.query(ProductUnitConversion).filter(ProductUnitConversion.barcode == barcode).first()

    def _named(self):
        """Products with their units and brand loaded, one query each for the whole list."""
        return self.db.query(Product).options(
            selectinload(Product.base_unit), selectinload(Product.brand),
            selectinload(Product.unit_conversions).joinedload(ProductUnitConversion.from_unit))

    def search_active(self, keyword: str):
        return self._named().filter(
            Product.is_active == True
        ).filter(
            or_(
                Product.product_name.ilike(f"%{keyword}%"),
                Product.sku.ilike(f"%{keyword}%"),
                Product.barcode.ilike(f"%{keyword}%"),
                Product.unit_conversions.any(ProductUnitConversion.barcode.ilike(f"%{keyword}%")),
            )
        ).all()

    def list_query(self, *, search: str | None = None, status: str | None = None,
                   category_id: int | None = None, ids: list[int] | None = None):
        query = self._named()
        if ids is not None:
            query = query.filter(Product.id.in_(ids))
        if status == "inactive":
            query = query.filter(Product.is_active.is_(False))
        elif status != "all":
            query = query.filter(Product.is_active.is_(True))
        if category_id is not None:
            query = query.filter(Product.category_id == category_id)
        if search:
            like = f"%{search}%"
            query = query.filter(
                or_(
                    Product.product_name.ilike(like),
                    Product.sku.ilike(like),
                    Product.barcode.ilike(like),
                    Product.unit_conversions.any(ProductUnitConversion.barcode.ilike(like)),
                )
            )
        return query

    def get_active_by_barcode(self, barcode: str):
        """The product with this bar code, or with a unit that has it (``Product.unit_with_barcode``)."""
        return self.db.query(Product).filter(
            or_(Product.barcode == barcode,
                Product.unit_conversions.any(ProductUnitConversion.barcode == barcode)),
            Product.is_active == True
        ).first()

    def get_inactive_all(self):
        return self._named().filter(
            Product.is_active == False
        ).all()

