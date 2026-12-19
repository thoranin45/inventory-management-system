from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile, status

from app.core.dependencies import DatabaseSession, require_admin, require_warehouse
from app.models import User
from app.schemas.company_profile_schema import CompanyProfileResponse, CompanyProfileUpdate, PromptPayCheckResponse
from app.schemas.response import ApiResponse
from app.services.company_profile_service import (
    delete_company_logo_service,
    get_company_logo_png,
    get_company_profile_service,
    promptpay_check_service,
    save_company_logo_service,
    update_company_profile_service,
)

router = APIRouter(
    dependencies=[Depends(require_warehouse)],
    prefix="/company-profile",
    tags=["Company profile"],
)


@router.get("", response_model=ApiResponse[CompanyProfileResponse])
def get_company_profile(db: DatabaseSession) -> ApiResponse[CompanyProfileResponse]:
    return ApiResponse(
        message="Company profile retrieved successfully",
        data=get_company_profile_service(db),
    )


@router.put("", response_model=ApiResponse[CompanyProfileResponse])
def update_company_profile(
    data: CompanyProfileUpdate,
    db: DatabaseSession,
    current_user: User = Depends(require_admin),
) -> ApiResponse[CompanyProfileResponse]:
    return ApiResponse(
        message="Company profile updated successfully",
        data=update_company_profile_service(db, data, current_user),
    )


@router.get("/promptpay-check", response_model=ApiResponse[PromptPayCheckResponse])
def promptpay_check(
    db: DatabaseSession,
    current_user: User = Depends(require_admin),
) -> ApiResponse[PromptPayCheckResponse]:
    """I3: a 1-baht QR for the saved PromptPay id, to scan and see whose account it is."""
    return ApiResponse(message="PromptPay check QR built", data=promptpay_check_service(db))


@router.get(
    "/logo",
    response_class=Response,
    responses={200: {"content": {"image/png": {}}}, 404: {"description": "No logo uploaded"}},
)
def get_company_logo(db: DatabaseSession) -> Response:
    """UI pack 3b: the stored logo (PNG). Signed-in users only, like the profile."""
    png = get_company_logo_png(db)
    if png is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No company logo uploaded")
    return Response(content=png, media_type="image/png", headers={"Cache-Control": "private, no-store"})


@router.put("/logo", response_model=ApiResponse[CompanyProfileResponse])
def upload_company_logo(
    db: DatabaseSession,
    current_user: User = Depends(require_admin),
    file: UploadFile = File(...),
) -> ApiResponse[CompanyProfileResponse]:
    return ApiResponse(
        message="Company logo saved successfully",
        data=save_company_logo_service(db, file, current_user),
    )


@router.delete("/logo", response_model=ApiResponse[CompanyProfileResponse])
def delete_company_logo(
    db: DatabaseSession,
    current_user: User = Depends(require_admin),
) -> ApiResponse[CompanyProfileResponse]:
    return ApiResponse(
        message="Company logo removed successfully",
        data=delete_company_logo_service(db, current_user),
    )
