"""Break-glass: set a user's password on the server (go-live G2).

Use it only when nobody can sign in as an admin, for example when the only
admin forgot their password. Everyone else changes passwords in the app:
the user menu has "Change password", and an admin resets other users'
passwords on the Users page.

Run it inside the api container, on the production host:

    docker compose -f compose.prod.yml exec api python scripts/set_password.py --username admin

It asks for the new password twice and doesn't show it. It:
- applies the app's password rules (app/core/password_policy.py);
- ends every session of that user and clears "must change password";
- with --activate, also turns a deactivated account back on;
- writes an audit row (action PASSWORD_SET_ON_SERVER);
- never prints the password, and exits non-zero on every refusal.
"""
from __future__ import annotations

import argparse
import getpass
import sys
from datetime import datetime, timezone
from pathlib import Path

# `python scripts/set_password.py` puts scripts/ on sys.path, not the project
# root that holds the `app` package.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

AUDIT_USERNAME = "set_password.py"


class RefusedError(Exception):
    pass


def set_password(session, username: str, password: str, *, activate: bool = False) -> None:
    """Set the password in the caller's transaction; the caller commits."""
    from sqlalchemy import select

    from app.core.password_policy import password_problem
    from app.core.security import hash_password
    from app.models import AuditLog, User

    user = session.execute(
        select(User).where(User.username == username).with_for_update()
    ).scalar_one_or_none()
    if user is None:
        raise RefusedError(f"no user named {username!r}")

    problem = password_problem(password, user.username)
    if problem is not None:
        raise RefusedError(problem)

    user.password_hash = hash_password(password)
    user.must_change_password = False
    user.password_changed_at = datetime.now(timezone.utc)
    user.token_version = int(user.token_version or 0) + 1
    done = ["password set", "sessions ended"]
    if activate and user.is_active is False:
        user.is_active = True
        done.append("account activated")

    session.add(AuditLog(
        username=AUDIT_USERNAME,
        action="PASSWORD_SET_ON_SERVER",
        table_name="users",
        record_id=user.id,
        description=f"Break-glass script on the server for {user.username}: {', '.join(done)}",
    ))
    session.flush()


def main(argv: list[str] | None = None, prompt=getpass.getpass) -> int:
    parser = argparse.ArgumentParser(
        description="Set a user's password when nobody can sign in as an admin.",
    )
    parser.add_argument("--username", required=True, help="exact username, as used to sign in")
    parser.add_argument(
        "--activate",
        action="store_true",
        help="also turn the account back on if it was deactivated",
    )
    args = parser.parse_args(argv)
    username = args.username.strip()

    try:
        first = prompt("New password: ")
        second = prompt("Type it again: ")
    except (EOFError, KeyboardInterrupt):
        print("REFUSED: no password entered", file=sys.stderr)
        return 2
    if first != second:
        print("REFUSED: the two passwords differ", file=sys.stderr)
        return 2

    # Imported here, not at the top, so tests can point it at their database.
    from app.database import SessionLocal

    session = SessionLocal()
    try:
        set_password(session, username, first, activate=args.activate)
        session.commit()
    except RefusedError as exc:
        session.rollback()
        print(f"REFUSED: {exc}", file=sys.stderr)
        return 2
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()

    print(f"Password set for {username!r}. All their sessions were ended.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
