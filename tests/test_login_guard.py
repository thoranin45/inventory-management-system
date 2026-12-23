"""Per-account sign-in limit and the audit trail of refused sign-ins."""
import pytest

from app.core import login_guard
from app.core.config import settings
from app.models import AuditLog, User

GOOD = "AdminTest123!"


@pytest.fixture(autouse=True)
def small_limit(monkeypatch):
    monkeypatch.setattr(settings, "account_login_max_failures", 3)
    monkeypatch.setattr(settings, "account_login_window_seconds", 900)
    # One proxy in front, so X-Forwarded-For names the client address.
    monkeypatch.setattr(settings, "trusted_proxy_count", 1)


def sign_in(client, username, password, ip, path="login"):
    headers = {"X-Forwarded-For": ip}
    body = {"username": username, "password": password}
    if path == "token":
        return client.post("/api/v1/auth/token", data=body, headers=headers)
    return client.post("/api/v1/auth/login", json=body, headers=headers)


def audit_rows(db_session, user):
    return (
        db_session.query(AuditLog)
        .filter(AuditLog.table_name == "users", AuditLog.record_id == user.id)
        .order_by(AuditLog.id)
        .all()
    )


@pytest.mark.parametrize("path", ["login", "token"])
def test_guessing_from_many_addresses_is_stopped(client, admin_user, path):
    for n in range(3):
        assert sign_in(client, admin_user.username, "wrong", f"203.0.113.{n}", path).status_code == 401

    refused = sign_in(client, admin_user.username, GOOD, "203.0.113.99", path)
    assert refused.status_code == 429
    assert 0 < int(refused.headers["Retry-After"]) <= 901
    assert refused.json()["success"] is False


def test_a_known_address_is_not_locked_out_by_a_stranger(client, admin_user):
    assert sign_in(client, admin_user.username, GOOD, "198.51.100.7").status_code == 200
    for n in range(5):
        sign_in(client, admin_user.username, "wrong", f"203.0.113.{n}")

    assert sign_in(client, admin_user.username, GOOD, "203.0.113.99").status_code == 429
    assert sign_in(client, admin_user.username, GOOD, "198.51.100.7").status_code == 200


def test_the_limit_is_per_account(client, admin_user, warehouse_user):
    for n in range(4):
        sign_in(client, admin_user.username, "wrong", f"203.0.113.{n}")
    assert sign_in(client, warehouse_user.username, "WarehouseTest123!", "203.0.113.99").status_code == 200


def test_old_failures_stop_counting(client, admin_user, monkeypatch):
    now = login_guard._now()
    clock = {"now": now}
    monkeypatch.setattr(login_guard, "_now", lambda: clock["now"])
    for n in range(3):
        sign_in(client, admin_user.username, "wrong", f"203.0.113.{n}")
    assert sign_in(client, admin_user.username, GOOD, "203.0.113.99").status_code == 429

    clock["now"] = now + 901
    assert sign_in(client, admin_user.username, GOOD, "203.0.113.99").status_code == 200


def test_an_unknown_username_answers_the_same_and_leaves_no_audit_row(client, db_session):
    before = db_session.query(AuditLog).count()
    answers = [sign_in(client, "typed-my-password-here", "x", f"203.0.113.{n}").status_code for n in range(4)]
    assert answers == [401, 401, 401, 429]
    assert db_session.query(AuditLog).count() == before


def test_refused_sign_ins_are_in_the_audit_log(client, admin_user, db_session):
    for n in range(4):
        sign_in(client, admin_user.username, "secret-guess", f"203.0.113.{n}")

    rows = audit_rows(db_session, admin_user)
    # The 4th attempt is refused before the password is looked at: no more rows,
    # so a flood cannot fill the table.
    assert [r.action for r in rows] == ["LOGIN_FAILED"] * 3 + ["LOGIN_LIMIT_REACHED"]
    assert "203.0.113.0" in rows[0].description and "wrong password" in rows[0].description
    assert all("secret-guess" not in r.description for r in rows)


def test_an_inactive_account_is_recorded(client, admin_user, db_session):
    db_session.query(User).filter(User.id == admin_user.id).update({"is_active": False})
    db_session.commit()
    assert sign_in(client, admin_user.username, GOOD, "203.0.113.1").status_code == 403
    assert [r.action for r in audit_rows(db_session, admin_user)] == ["LOGIN_FAILED"]


def test_made_up_usernames_cannot_fill_the_memory(monkeypatch):
    monkeypatch.setattr(login_guard, "_MAX_ENTRIES", 10)
    for n in range(50):
        login_guard.record_failure(f"user-{n}")
    assert len(login_guard._failures) <= 10
    assert "user-49" in login_guard._failures
