"""User administration and password changes (go-live G2).

Ending sessions: a password change or reset, or a change of role or status,
adds 1 to ``users.token_version``. ``get_current_user`` refuses a token whose
``tv`` claim is older, so the change ends every session issued before it.

Concurrency and the last admin: each admin change locks the acting admin's row
and the target row together, in id order, so two admins acting on each other
queue instead of deadlocking. Once the locks are held, both rows are read
again and the actor must still be an active admin. Nobody can change their
own role or status here, so after every committed change at least one active
admin (the actor) remains.
"""
from datetime import datetime, timezone
from typing import NoReturn

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.password_policy import password_problem
from app.core.security import hash_password, verify_password
from app.models import AuditLog, User
from app.schemas.user_schema import PasswordReset, UserCreate, UserUpdate


def _role(user: User) -> str:
    role = getattr(user, "role", None)
    if hasattr(role, "value"):
        role = role.value
    return str(role or "").upper()


def _fail(status_code: int, message: str) -> NoReturn:
    raise HTTPException(status_code=status_code, detail=message)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _lock_users(db: Session, *user_ids: int) -> dict[int, User]:
    """Lock the given users' rows (id order) and reload them from the database."""
    rows = db.execute(
        select(User)
        .where(User.id.in_(sorted(set(user_ids))))
        .order_by(User.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalars().all()
    return {row.id: row for row in rows}


def _locked_actor_and_target(db: Session, actor: User, user_id: int) -> tuple[User, User]:
    locked = _lock_users(db, actor.id, user_id)
    me = locked.get(actor.id)
    if me is None or me.is_active is False or _role(me) != "ADMIN":
        _fail(status.HTTP_403_FORBIDDEN, "Admin permission required")
    target = locked.get(user_id)
    if target is None:
        _fail(status.HTTP_404_NOT_FOUND, "User not found")
    return me, target


def _require_valid_password(password: str, username: str) -> None:
    problem = password_problem(password, username)
    if problem is not None:
        _fail(status.HTTP_422_UNPROCESSABLE_CONTENT, problem)


def _end_sessions(user: User) -> None:
    user.token_version = int(user.token_version or 0) + 1


def _audit(db: Session, actor_username: str, action: str, user: User, description: str) -> None:
    db.add(AuditLog(
        username=actor_username,
        action=action,
        table_name="users",
        record_id=user.id,
        description=description[:500],
    ))


def _commit(db: Session, user: User) -> User:
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(user)
    return user


def list_users(db: Session) -> list[User]:
    return list(
        db.execute(
            select(User).order_by(func.lower(User.username), User.id)
        ).scalars()
    )


def create_user(db: Session, actor: User, data: UserCreate) -> User:
    _require_valid_password(data.password, data.username)

    duplicate = db.execute(
        select(User.id).where(func.lower(User.username) == data.username.lower())
    ).first()
    if duplicate is not None:
        _fail(status.HTTP_409_CONFLICT, "Username already exists")

    user = User(
        username=data.username,
        password_hash=hash_password(data.password),
        role=data.role,
        is_active=True,
        token_version=0,
        must_change_password=data.must_change_password,
        password_changed_at=_now(),
    )
    db.add(user)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        _fail(status.HTTP_409_CONFLICT, "Username already exists")

    note = "; must choose a new password at first sign-in" if data.must_change_password else ""
    _audit(db, actor.username, "USER_CREATE", user,
           f"Created user {user.username} with role {data.role}{note}")
    return _commit(db, user)


def update_user(db: Session, actor: User, user_id: int, data: UserUpdate) -> User:
    if user_id == actor.id:
        _fail(status.HTTP_409_CONFLICT, "You cannot change your own role or status")

    me, user = _locked_actor_and_target(db, actor, user_id)

    changes: list[str] = []
    if data.role is not None and data.role != _role(user):
        changes.append(f"role {_role(user)} -> {data.role}")
        user.role = data.role
    if data.is_active is not None and data.is_active != bool(user.is_active):
        changes.append("activated" if data.is_active else "deactivated")
        user.is_active = data.is_active

    if not changes:
        # Nothing differs: keep the sessions and write no audit row.
        db.rollback()
        return user

    _end_sessions(user)
    _audit(db, me.username, "USER_UPDATE", user,
           f"User {user.username}: {', '.join(changes)}; sessions ended")
    return _commit(db, user)


def reset_password(db: Session, actor: User, user_id: int, data: PasswordReset) -> User:
    if user_id == actor.id:
        _fail(status.HTTP_409_CONFLICT, "Use Change password for your own account")

    me, user = _locked_actor_and_target(db, actor, user_id)
    _require_valid_password(data.new_password, user.username)

    user.password_hash = hash_password(data.new_password)
    user.must_change_password = data.must_change_password
    user.password_changed_at = _now()
    _end_sessions(user)

    note = "; must choose a new password at next sign-in" if data.must_change_password else ""
    _audit(db, me.username, "USER_PASSWORD_RESET", user,
           f"Password of {user.username} reset by an admin; sessions ended{note}")
    return _commit(db, user)


def change_own_password(db: Session, user_id: int, current_password: str, new_password: str) -> User:
    """Change a signed-in user's own password and end their other sessions.

    A wrong current password is a 400, never a 401: the frontend treats a 401
    as an expired session and would sign the user out.
    """
    user = _lock_users(db, user_id).get(user_id)
    if user is None:
        _fail(status.HTTP_401_UNAUTHORIZED, "Could not validate credentials")
    if user.is_active is False:
        _fail(status.HTTP_403_FORBIDDEN, "Inactive user")
    if not verify_password(current_password, user.password_hash):
        _fail(status.HTTP_400_BAD_REQUEST, "Current password is incorrect")
    if new_password == current_password:
        _fail(status.HTTP_422_UNPROCESSABLE_CONTENT,
              "New password must be different from the current password")
    _require_valid_password(new_password, user.username)

    user.password_hash = hash_password(new_password)
    user.must_change_password = False
    user.password_changed_at = _now()
    _end_sessions(user)

    _audit(db, user.username, "PASSWORD_CHANGE", user,
           "Password changed by its owner; other sessions ended")
    return _commit(db, user)
