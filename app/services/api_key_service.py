"""Keys that let another program hand in chat orders (``POST /public/chat-orders``), and nothing else."""
import hashlib
import hmac
import re
import secrets
from datetime import datetime, timezone

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import AppException
from app.core.unit_of_work import UnitOfWork
from app.models import ApiKey, AuditLog, User

PREFIX = "ims_"
# People paste this by hand: spaces too many, or "Bearer" twice, still say which key it is.
KEY_HEADER = re.compile(rf"(?:bearer\s+)+({PREFIX}\S+)", re.IGNORECASE)


def _hash(key: str) -> str:
    return hmac.new(settings.secret_key.encode(), f"ims-api-key:{key}".encode(), hashlib.sha256).hexdigest()


def _view(key: ApiKey, created_by: str | None) -> dict:
    return {"id": key.id, "name": key.name, "last_characters": key.last_characters, "created_at": key.created_at,
            "created_by": created_by, "last_used_at": key.last_used_at}


def list_keys_service(db: Session) -> list[dict]:
    rows = db.execute(select(ApiKey, User.username).outerjoin(User, User.id == ApiKey.created_by_user_id)
                      .order_by(ApiKey.id))
    return [_view(key, username) for key, username in rows]


def create_key_service(db: Session, name: str, user: User) -> dict:
    """The only answer that ever holds the key itself."""
    secret = PREFIX + secrets.token_urlsafe(32)
    with UnitOfWork(db):
        key = ApiKey(name=name, key_hash=_hash(secret), last_characters=secret[-4:], created_by_user_id=user.id)
        db.add(key)
        db.flush()
        db.refresh(key)
        _audit(db, user, "CREATE_API_KEY", key)
    return {"key": secret, **_view(key, user.username)}


def delete_key_service(db: Session, key_id: int, user: User) -> None:
    """Stops the key at once. The orders it handed in stay."""
    with UnitOfWork(db):
        key = db.get(ApiKey, key_id)
        if key is None:
            raise AppException("API key not found", 404)
        _audit(db, user, "DELETE_API_KEY", key)
        db.delete(key)


def _audit(db: Session, user: User, action: str, key: ApiKey) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name="api_keys", record_id=key.id,
                    description=f"API key {key.name} (...{key.last_characters})"))


def key_of_request(db: Session, authorization: str | None) -> ApiKey:
    """The key of an ``Authorization: Bearer ims_...`` header, or 401."""
    header = KEY_HEADER.fullmatch((authorization or "").strip())
    key = header and db.execute(select(ApiKey).where(ApiKey.key_hash == _hash(header[1]))).scalar_one_or_none()
    if key is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid API key", headers={"WWW-Authenticate": "Bearer"})
    return key


def mark_used(key: ApiKey) -> None:
    key.last_used_at = datetime.now(timezone.utc)
