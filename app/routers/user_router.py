"""Admin user management (go-live G2). Every change is audit-logged.

Rules (see app/services/user_admin_service.py):
- nobody can change their own role or status, or reset their own password
  here (use POST /auth/change-password);
- a change of role or status, or a password reset, ends that user's sessions;
- changes are serialized under row locks, so at least one active admin always
  remains.
"""
from typing import Annotated

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.dependencies import require_admin
from app.database import get_db
from app.models import User
from app.schemas.response import ApiResponse
from app.schemas.user_schema import PasswordReset, UserCreate, UserOut, UserUpdate
from app.services import user_admin_service

router = APIRouter(
    prefix="/users",
    tags=["Users"],
    dependencies=[Depends(require_admin)],
)

DatabaseSession = Annotated[Session, Depends(get_db)]
AdminUser = Annotated[User, Depends(require_admin)]


@router.get("", response_model=ApiResponse[list[UserOut]])
def list_users(db: DatabaseSession) -> ApiResponse[list[UserOut]]:
    users = user_admin_service.list_users(db)
    return ApiResponse(
        message="Users retrieved successfully",
        data=[UserOut.model_validate(user) for user in users],
    )


@router.post("", status_code=status.HTTP_201_CREATED, response_model=ApiResponse[UserOut])
def create_user(payload: UserCreate, db: DatabaseSession, admin: AdminUser) -> ApiResponse[UserOut]:
    user = user_admin_service.create_user(db, admin, payload)
    return ApiResponse(message="User created", data=UserOut.model_validate(user))


@router.patch("/{user_id}", response_model=ApiResponse[UserOut])
def update_user(
    user_id: int,
    payload: UserUpdate,
    db: DatabaseSession,
    admin: AdminUser,
) -> ApiResponse[UserOut]:
    user = user_admin_service.update_user(db, admin, user_id, payload)
    return ApiResponse(message="User updated", data=UserOut.model_validate(user))


@router.post("/{user_id}/reset-password", response_model=ApiResponse[UserOut])
def reset_password(
    user_id: int,
    payload: PasswordReset,
    db: DatabaseSession,
    admin: AdminUser,
) -> ApiResponse[UserOut]:
    user = user_admin_service.reset_password(db, admin, user_id, payload)
    return ApiResponse(message="Password reset", data=UserOut.model_validate(user))
