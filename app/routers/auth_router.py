from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Request,
    status,
)
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.orm import Session

from app.core import login_guard
from app.core.dependencies import require_admin
from app.core.logger import logger
from app.core.security import (
    get_current_user_allow_password_change,
    validate_user_role,
    create_access_token,
    hash_password,
    verify_password,
)
from app.database import get_db
from app.middleware.client_ip import resolve_client_ip
from app.models import AuditLog, User
from app.schemas.user_schema import (
    PasswordChange,
    UserLogin,
    UserMe,
    UserRegister,
)
from app.services import user_admin_service


router = APIRouter(
    prefix="/auth",
    tags=["Auth"],
)


def _sign_in_failed(
    db: Session,
    username: str,
    db_user: User | None,
    client_ip: str,
    reason: str,
) -> None:
    """Count and record a refused sign-in.

    Only a real account gets audit rows. For an unknown username the typed
    text is not kept anywhere: people sometimes type their password there.
    """
    reached_limit = login_guard.record_failure(username)

    if db_user is None:
        logger.warning(f"LOGIN_FAILED | ip={client_ip} | reason=unknown_username")
        return

    logger.warning(f"LOGIN_FAILED | ip={client_ip} | user_id={db_user.id} | reason={reason}")
    details = {"wrong_password": "wrong password", "inactive": "account is inactive"}
    rows = [("LOGIN_FAILED", f"Sign-in refused from {client_ip}: {details[reason]}")]
    if reached_limit:
        rows.append(("LOGIN_LIMIT_REACHED", "Too many failed sign-ins: new addresses must wait"))
    for action, description in rows:
        db.add(AuditLog(
            username=db_user.username,
            action=action,
            table_name="users",
            record_id=db_user.id,
            description=description[:500],
        ))
    db.commit()


def authenticate_user(
    db: Session,
    username: str,
    password: str,
    client_ip: str = "-",
) -> User:
    """
    Validate username and password.
    """

    wait = login_guard.seconds_until_allowed(username, client_ip)
    if wait:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many requests",
            headers={"Retry-After": str(wait)},
        )

    db_user = (
        db.query(User)
        .filter(
            User.username == username
        )
        .first()
    )

    if db_user is None or not verify_password(
        password,
        db_user.password_hash,
    ):
        _sign_in_failed(db, username, db_user, client_ip, "wrong_password")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password",
            headers={
                "WWW-Authenticate": "Bearer",
            },
        )

    if (
        hasattr(db_user, "is_active")
        and db_user.is_active is False
    ):
        _sign_in_failed(db, username, db_user, client_ip, "inactive")
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Inactive user",
        )

    validate_user_role(db_user)
    login_guard.record_success(username, client_ip)
    return db_user


def generate_token(
    user: User,
) -> dict:
    """
    Generate JWT access token.
    """

    role = getattr(
        user,
        "role",
        None,
    )

    if hasattr(role, "value"):
        role = role.value

    access_token = create_access_token(
        {
            "sub": str(user.id),
            "username": user.username,
            "role": role,
            # Go-live G2: checked against users.token_version on every request.
            "tv": int(getattr(user, "token_version", 0) or 0),
        }
    )

    return {
        "access_token": access_token,
        "token_type": "bearer",
    }


@router.post(
    "/register",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_admin)],
)
def register_user(
    user: UserRegister,
    db: Session = Depends(get_db),
):
    existing_user = (
        db.query(User)
        .filter(
            User.username == user.username
        )
        .first()
    )

    if existing_user is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username already exists",
        )

    new_user = User(
        username=user.username,
        password_hash=hash_password(
            user.password
        ),
        role=user.role,
    )

    db.add(new_user)

    try:
        db.commit()
        db.refresh(new_user)

    except Exception:
        db.rollback()
        raise

    return {
        "success": True,
        "message": "User registered successfully",
        "data": {
            "id": new_user.id,
            "username": new_user.username,
            "role": new_user.role,
        },
    }


@router.post(
    "/login",
)
def login_user(
    user: UserLogin,
    request: Request,
    db: Session = Depends(get_db),
):
    """
    JSON login endpoint.

    Intended for frontend applications and API clients.
    """

    db_user = authenticate_user(
        db=db,
        username=user.username,
        password=user.password,
        client_ip=resolve_client_ip(request),
    )

    return generate_token(
        db_user
    )


@router.get(
    "/me",
    response_model=UserMe,
    summary="Current authenticated user",
)
def read_current_user(
    current_user: User = Depends(get_current_user_allow_password_change),
) -> UserMe:
    """Frontend session bootstrap: who am I and what may I do.

    Returns only id / username / role / is_active / must_change_password / can_see_pay —
    never the password hash or any token material. It answers even when the
    user must change their password, so the frontend can send them to the
    change-password screen.
    """
    role = getattr(current_user, "role", None)
    if hasattr(role, "value"):
        role = role.value

    return UserMe(
        id=current_user.id,
        username=current_user.username,
        role=role,
        is_active=bool(getattr(current_user, "is_active", True)),
        must_change_password=getattr(current_user, "must_change_password", False) is True,
        can_see_pay=getattr(current_user, "can_see_pay", False) is True,
    )


@router.post(
    "/change-password",
    summary="Change your own password",
)
def change_own_password(
    payload: PasswordChange,
    current_user: User = Depends(get_current_user_allow_password_change),
    db: Session = Depends(get_db),
):
    """Change the signed-in user's password.

    Ends every other session of this user and returns a new token for this
    one, so the caller stays signed in. Also clears ``must_change_password``.
    A wrong current password is a 400 (not 401, which the frontend reads as
    an expired session). Throttled like sign-in, in its own bucket.
    """
    user = user_admin_service.change_own_password(
        db,
        current_user.id,
        payload.current_password,
        payload.new_password,
    )

    return generate_token(
        user
    )


@router.post(
    "/token",
)
def oauth2_login(
    form_data: Annotated[
        OAuth2PasswordRequestForm,
        Depends(),
    ],
    request: Request,
    db: Session = Depends(get_db),
):
    """
    OAuth2 login endpoint used by Swagger Authorize.
    """

    db_user = authenticate_user(
        db=db,
        username=form_data.username,
        password=form_data.password,
        client_ip=resolve_client_ip(request),
    )

    return generate_token(
        db_user
    )
