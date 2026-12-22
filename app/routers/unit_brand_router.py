"""Units and brands: everyone signed in reads them, an admin changes them."""
from fastapi import APIRouter, Depends, status

from app.core.dependencies import DatabaseSession, require_admin, require_warehouse
from app.core.pagination import ListParams, list_params
from app.models import User
from app.schemas.response import ApiResponse
from app.schemas.unit_brand_schema import NameInput, NameRow
from app.services import unit_brand_service as service

units_router = APIRouter(prefix="/units", tags=["Units"], dependencies=[Depends(require_warehouse)])
brands_router = APIRouter(prefix="/brands", tags=["Brands"], dependencies=[Depends(require_warehouse)])


@units_router.get("")
def list_units(db: DatabaseSession, params: ListParams = Depends(list_params)) -> dict:
    return service.list_service(db, service.UNITS, params)


@units_router.post("", status_code=status.HTTP_201_CREATED, response_model=ApiResponse[NameRow])
def create_unit(data: NameInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return ApiResponse(message="Unit created", data=service.create_service(db, service.UNITS, data.name, user))


@units_router.put("/{unit_id}", response_model=ApiResponse[NameRow])
def rename_unit(unit_id: int, data: NameInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return ApiResponse(message="Unit updated", data=service.rename_service(db, service.UNITS, unit_id, data.name, user))


@units_router.delete("/{unit_id}", response_model=ApiResponse[NameRow])
def delete_unit(unit_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return ApiResponse(message="Unit deleted", data=service.delete_service(db, service.UNITS, unit_id, user))


@brands_router.get("")
def list_brands(db: DatabaseSession, params: ListParams = Depends(list_params)) -> dict:
    return service.list_service(db, service.BRANDS, params)


@brands_router.post("", status_code=status.HTTP_201_CREATED, response_model=ApiResponse[NameRow])
def create_brand(data: NameInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return ApiResponse(message="Brand created", data=service.create_service(db, service.BRANDS, data.name, user))


@brands_router.put("/{brand_id}", response_model=ApiResponse[NameRow])
def rename_brand(brand_id: int, data: NameInput, db: DatabaseSession, user: User = Depends(require_admin)):
    return ApiResponse(message="Brand updated", data=service.rename_service(db, service.BRANDS, brand_id, data.name, user))


@brands_router.delete("/{brand_id}", response_model=ApiResponse[NameRow])
def delete_brand(brand_id: int, db: DatabaseSession, user: User = Depends(require_admin)):
    return ApiResponse(message="Brand deleted", data=service.delete_service(db, service.BRANDS, brand_id, user))
