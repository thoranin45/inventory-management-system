from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
import jwt
from passlib.context import CryptContext
from sqlalchemy.orm import Session

from app.core.config import settings
from app.database import get_db
from app.models import User


SECRET_KEY = settings.secret_key
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = settings.access_token_expire_minutes


pwd_context = CryptContext(
    schemes=["bcrypt"],
    deprecated="auto",
)


oauth2_scheme = OAuth2PasswordBearer(
    tokenUrl="/api/v1/auth/token",
)


def hash_password(password: str) -> str:
    return pwd_context.hash(password)


def verify_password(
    plain_password: str,
    hashed_password: str,
) -> bool:
    return pwd_context.verify(
        plain_password,
        hashed_password,
    )


def create_access_token(
    data: dict,
    expires_delta: timedelta | None = None,
) -> str:
    to_encode = data.copy()

    now = datetime.now(timezone.utc)

    expire = now + (
        expires_delta
        if expires_delta is not None
        else timedelta(
            minutes=ACCESS_TOKEN_EXPIRE_MINUTES
        )
    )

    to_encode.update(
        {
            "iat": now,
            "exp": expire,
        }
    )

    return jwt.encode(
        to_encode,
        SECRET_KEY,
        algorithm=ALGORITHM,
    )


CASHIER = "CASHIER"


def _role(user: User) -> str:
    return str(getattr(user, "role", None) or "").upper()


def validate_user_role(user: User) -> None:
    if _role(user) not in {"ADMIN", "WAREHOUSE", CASHIER}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account role is not authorized",
        )


PASSWORD_CHANGE_REQUIRED = "Password change required"


def _user_from_token(
    token: str,
    db: Session,
    request: Request | None,
) -> User:
    """Resolve a bearer token to its active user, or raise 401/403."""
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={
            "WWW-Authenticate": "Bearer",
        },
    )

    try:
        payload = jwt.decode(
            token,
            SECRET_KEY,
            algorithms=[ALGORITHM],
        )

        subject = payload.get("sub")

        if subject is None:
            raise credentials_exception

        try:
            user_id = int(subject)

        except (TypeError, ValueError):
            raise credentials_exception

    except jwt.InvalidTokenError:
        raise credentials_exception

    user = db.get(
        User,
        user_id,
    )

    if user is None:
        raise credentials_exception

    if (
        hasattr(user, "is_active")
        and user.is_active is False
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Inactive user",
        )

    # Go-live G2: a password change or reset, or a change of role or status,
    # bumps users.token_version and so ends every token issued before it.
    # Tokens issued before the "tv" claim existed count as version 0.
    token_version = payload.get("tv", 0)
    if (
        type(token_version) is not int
        or token_version != int(user.token_version or 0)
    ):
        raise credentials_exception

    # Make the authenticated id available to the request logger without
    # exposing username/role in bulk log lines.
    if request is not None:
        try:
            request.state.user_id = user.id
        except Exception:
            pass

    return user


def _user_with_own_password(token: str, db: Session, request: Request | None) -> User:
    """The signed-in user, refused until a password set by an admin (``must_change_password``) is changed."""
    user = _user_from_token(token, db, request)

    if getattr(user, "must_change_password", False) is True:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=PASSWORD_CHANGE_REQUIRED,
        )

    return user


def get_current_user(
    token: Annotated[
        str,
        Depends(oauth2_scheme),
    ],
    db: Annotated[
        Session,
        Depends(get_db),
    ],
    request: Request = None,
) -> User:
    """The signed-in user, for every route except two kinds.

    A cashier is refused here, so a route is closed to them unless it says
    otherwise: only the counter sale routes do, with ``get_counter_user``.
    ``GET /auth/me`` and ``POST /auth/change-password`` use
    ``get_current_user_allow_password_change``, which also lets in a user who
    must still change a password set by an admin.
    """
    user = _user_with_own_password(token, db, request)

    if _role(user) == CASHIER:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="A cashier account can only sell at the counter",
        )

    return user


def get_counter_user(
    token: Annotated[
        str,
        Depends(oauth2_scheme),
    ],
    db: Annotated[
        Session,
        Depends(get_db),
    ],
    request: Request = None,
) -> User:
    """Who may sell at the counter: a cashier or an admin."""
    user = _user_with_own_password(token, db, request)

    if _role(user) not in {"ADMIN", CASHIER}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Cashier permission required",
        )

    return user


def get_current_user_allow_password_change(
    token: Annotated[
        str,
        Depends(oauth2_scheme),
    ],
    db: Annotated[
        Session,
        Depends(get_db),
    ],
    request: Request = None,
) -> User:
    """Like ``get_current_user``, but lets a user who must change their
    password through. Use it only for ``/auth/me`` and
    ``/auth/change-password``."""
    return _user_from_token(token, db, request)
