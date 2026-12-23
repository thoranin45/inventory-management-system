"""Warehouses and locations: everyone signed in reads them, an admin changes them."""
from fastapi import APIRouter, Depends, Query, status

from app.core.dependencies import DatabaseSession, require_admin, require_warehouse
from app.models import User
from app.schemas.response import ApiResponse
from app.schemas.warehouse_schema import WarehouseInput, WarehouseLocationInput, WarehouseResponse
from app.services import warehouse_service as service

router = APIRouter(
    dependencies=[Depends(require_warehouse)],
    prefix="/warehouses",
    tags=["Warehouses"],
)


@router.get("", response_model=ApiResponse[list[WarehouseResponse]])
def list_warehouses(
    db: DatabaseSession,
    active_only: bool = Query(default=True),
):
    return ApiResponse(
        message="Warehouses retrieved successfully",
        data=service.list_service(db, active_only=active_only),
    )


@router.post("", status_code=status.HTTP_201_CREATED, response_model=ApiResponse[WarehouseResponse])
def create_warehouse(data: WarehouseInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return ApiResponse(message="Warehouse created", data=service.create_warehouse_service(db, data, user))


@router.put("/{warehouse_id}", response_model=ApiResponse[WarehouseResponse])
def update_warehouse(warehouse_id: int, data: WarehouseInput, db: DatabaseSession,
                     user: User = Depends(require_admin)):
    return ApiResponse(message="Warehouse updated",
                       data=service.update_warehouse_service(db, warehouse_id, data, user))


@router.post("/{warehouse_id}/locations", status_code=status.HTTP_201_CREATED,
             response_model=ApiResponse[WarehouseResponse])
def create_location(warehouse_id: int, data: WarehouseLocationInput, db: DatabaseSession,
                    user: User = Depends(require_admin)):
    return ApiResponse(message="Location created",
                       data=service.create_location_service(db, warehouse_id, data, user))


@router.put("/{warehouse_id}/locations/{location_id}", response_model=ApiResponse[WarehouseResponse])
def update_location(warehouse_id: int, location_id: int, data: WarehouseLocationInput, db: DatabaseSession,
                    user: User = Depends(require_admin)):
    return ApiResponse(message="Location updated",
                       data=service.update_location_service(db, warehouse_id, location_id, data, user))
