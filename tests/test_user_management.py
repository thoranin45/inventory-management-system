"""Go-live G2: change password, admin user management, ending sessions."""
import os
import threading
from uuid import uuid4

import jwt
import pytest
from fastapi import HTTPException

from app.core.password_policy import password_problem
from app.core.security import ALGORITHM, SECRET_KEY, create_access_token, hash_password, verify_password
from app.middleware.rate_limit import reset_rate_limit_state
from app.models import AuditLog, User
from app.schemas.user_schema import UserUpdate
from app.services import user_admin_service
from tests.conftest import TestingSessionLocal

ADMIN_PASSWORD = "AdminTest123!"
NEW_PASSWORD = "brand-new-pass-42"
TEMP_PASSWORD = "temp-pass-2026"


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _login(client, username: str, password: str):
    return client.post("/api/v1/auth/login", json={"username": username, "password": password})


def _token(client, username: str, password: str) -> str:
    response = _login(client, username, password)
    assert response.status_code == 200, response.text
    return response.json()["access_token"]


def _make_user(db, *, role="WAREHOUSE", password=TEMP_PASSWORD, must_change=False, active=True) -> User:
    user = User(
        username=f"g2_{uuid4().hex[:10]}",
        password_hash=hash_password(password),
        role=role,
        is_active=active,
        must_change_password=must_change,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def _fresh(db, user_id: int) -> User:
    db.expire_all()
    return db.get(User, user_id)


def _audits(db, user_id: int, action: str) -> list[AuditLog]:
    db.expire_all()
    return (
        db.query(AuditLog)
        .filter(AuditLog.table_name == "users", AuditLog.record_id == user_id, AuditLog.action == action)
        .order_by(AuditLog.id)
        .all()
    )


# ---------------------------------------------------------------- policy


@pytest.mark.parametrize("password,username,problem", [
    ("", "bob", "must not be blank"),
    ("          ", "bob", "must not be blank"),
    ("short-pw1", "bob", "at least 10 characters"),
    ("ก" * 25, "bob", "must not exceed 72 UTF-8 bytes"),
    ("Somchai.Warehouse", "somchai.warehouse", "same as the username"),
    ("long-enough-1", "bob", None),
    ("รหัสผ่านไทยยาวพอ", "bob", None),
])
def test_password_policy(password, username, problem):
    result = password_problem(password, username)
    if problem is None:
        assert result is None
    else:
        assert problem in result


# ------------------------------------------------------- change password


def test_change_password_ends_other_sessions_and_returns_a_fresh_token(client, admin_user, db_session):
    old_token = _token(client, admin_user.username, ADMIN_PASSWORD)
    response = client.post(
        "/api/v1/auth/change-password",
        headers=_bearer(old_token),
        json={"current_password": ADMIN_PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert response.status_code == 200, response.text
    new_token = response.json()["access_token"]
    assert jwt.decode(new_token, SECRET_KEY, algorithms=[ALGORITHM])["tv"] == 1

    assert client.get("/api/v1/auth/me", headers=_bearer(old_token)).status_code == 401
    assert client.get("/api/v1/auth/me", headers=_bearer(new_token)).status_code == 200
    assert _login(client, admin_user.username, ADMIN_PASSWORD).status_code == 401
    assert _login(client, admin_user.username, NEW_PASSWORD).status_code == 200

    user = _fresh(db_session, admin_user.id)
    assert user.token_version == 1
    assert user.password_changed_at is not None
    assert verify_password(NEW_PASSWORD, user.password_hash)
    [audit] = _audits(db_session, admin_user.id, "PASSWORD_CHANGE")
    assert audit.username == admin_user.username
    assert NEW_PASSWORD not in audit.description and ADMIN_PASSWORD not in audit.description


def test_wrong_current_password_is_400_and_changes_nothing(client, admin_user, admin_headers, db_session):
    response = client.post(
        "/api/v1/auth/change-password",
        headers=admin_headers,
        json={"current_password": "not-my-password", "new_password": NEW_PASSWORD},
    )
    # 400, not 401: the frontend signs the user out on any 401.
    assert response.status_code == 400
    assert response.json()["message"] == "Current password is incorrect"
    assert client.get("/api/v1/auth/me", headers=admin_headers).status_code == 200
    user = _fresh(db_session, admin_user.id)
    assert user.token_version == 0
    assert verify_password(ADMIN_PASSWORD, user.password_hash)
    assert _audits(db_session, admin_user.id, "PASSWORD_CHANGE") == []


@pytest.mark.parametrize("new_password,message", [
    ("short-pw1", "Password must be at least 10 characters"),
    ("x" * 73, "Password must not exceed 72 UTF-8 bytes"),
    (ADMIN_PASSWORD, "New password must be different from the current password"),
])
def test_change_password_policy(client, admin_user, admin_headers, db_session, new_password, message):
    response = client.post(
        "/api/v1/auth/change-password",
        headers=admin_headers,
        json={"current_password": ADMIN_PASSWORD, "new_password": new_password},
    )
    assert response.status_code == 422
    assert response.json()["message"] == message
    assert _fresh(db_session, admin_user.id).token_version == 0


def test_change_password_rejects_the_username(client, db_session):
    user = _make_user(db_session, password="first-password-1")
    token = _token(client, user.username, "first-password-1")
    response = client.post(
        "/api/v1/auth/change-password",
        headers=_bearer(token),
        json={"current_password": "first-password-1", "new_password": user.username.upper()},
    )
    assert response.status_code == 422
    assert response.json()["message"] == "Password must not be the same as the username"


def test_change_password_needs_a_session(client):
    response = client.post(
        "/api/v1/auth/change-password",
        json={"current_password": "a", "new_password": NEW_PASSWORD},
    )
    assert response.status_code == 401


# ------------------------------------------------- must change password


def test_must_change_password_blocks_everything_except_me_and_change(client, db_session):
    user = _make_user(db_session, must_change=True)
    token = _token(client, user.username, TEMP_PASSWORD)

    me = client.get("/api/v1/auth/me", headers=_bearer(token))
    assert me.status_code == 200
    assert me.json()["must_change_password"] is True

    blocked = client.get("/api/v1/warehouses", headers=_bearer(token))
    assert blocked.status_code == 403
    assert blocked.json()["message"] == "Password change required"

    changed = client.post(
        "/api/v1/auth/change-password",
        headers=_bearer(token),
        json={"current_password": TEMP_PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert changed.status_code == 200
    fresh = _bearer(changed.json()["access_token"])
    assert client.get("/api/v1/warehouses", headers=fresh).status_code == 200
    assert client.get("/api/v1/auth/me", headers=fresh).json()["must_change_password"] is False
    assert _fresh(db_session, user.id).must_change_password is False


def test_me_reports_must_change_password_false_by_default(client, admin_headers):
    body = client.get("/api/v1/auth/me", headers=admin_headers).json()
    assert body["must_change_password"] is False
    assert "token_version" not in body and "password_hash" not in body


# --------------------------------------------------------- token version


def test_login_token_carries_the_token_version(client, db_session):
    user = _make_user(db_session)
    user.token_version = 7
    db_session.commit()
    token = _token(client, user.username, TEMP_PASSWORD)
    assert jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])["tv"] == 7
    assert client.get("/api/v1/auth/me", headers=_bearer(token)).status_code == 200


def test_tokens_issued_before_the_upgrade_still_work_at_version_zero(client, admin_user):
    legacy = create_access_token({"sub": str(admin_user.id)})  # no "tv" claim
    assert client.get("/api/v1/auth/me", headers=_bearer(legacy)).status_code == 200


@pytest.mark.parametrize("claim", [1, -1, "0", None, 0.0])
def test_a_token_with_another_version_is_refused(client, admin_user, claim):
    token = create_access_token({"sub": str(admin_user.id), "tv": claim})
    assert client.get("/api/v1/auth/me", headers=_bearer(token)).status_code == 401


# ------------------------------------------------------ admin: list/create


def test_admin_lists_users_without_secrets(admin_client, admin_user):
    response = admin_client.get("/api/v1/users")
    assert response.status_code == 200
    rows = response.json()["data"]
    mine = next(row for row in rows if row["id"] == admin_user.id)
    assert mine["role"] == "ADMIN"
    assert set(mine) == {"id", "username", "role", "is_active", "must_change_password", "can_see_pay", "password_changed_at"}


def test_admin_creates_a_user_who_must_change_the_password(admin_client, client, admin_user, db_session):
    name = f"New.User_{uuid4().hex[:6]}"
    response = admin_client.post(
        "/api/v1/users", json={"username": f"  {name} ", "password": TEMP_PASSWORD, "role": "warehouse"},
    )
    assert response.status_code == 201, response.text
    data = response.json()["data"]
    assert data["username"] == name.lower()
    assert (data["role"], data["is_active"], data["must_change_password"]) == ("WAREHOUSE", True, True)
    assert TEMP_PASSWORD not in response.text

    token = _token(client, name.lower(), TEMP_PASSWORD)
    assert client.get("/api/v1/warehouses", headers=_bearer(token)).status_code == 403

    [audit] = _audits(db_session, data["id"], "USER_CREATE")
    assert audit.username == admin_user.username
    assert TEMP_PASSWORD not in audit.description


def test_admin_can_create_a_user_with_a_final_password(admin_client, client):
    name = f"final_{uuid4().hex[:6]}"
    response = admin_client.post("/api/v1/users", json={
        "username": name, "password": TEMP_PASSWORD, "role": "ADMIN", "must_change_password": False,
    })
    assert response.status_code == 201
    token = _token(client, name, TEMP_PASSWORD)
    assert client.get("/api/v1/warehouses", headers=_bearer(token)).status_code == 200


def test_create_refuses_a_duplicate_name_in_any_case(admin_client, db_session):
    existing = _make_user(db_session)
    existing.username = f"Mixed_{uuid4().hex[:6]}"
    db_session.commit()
    response = admin_client.post(
        "/api/v1/users", json={"username": existing.username.lower(), "password": TEMP_PASSWORD, "role": "WAREHOUSE"},
    )
    assert response.status_code == 409
    assert response.json()["message"] == "Username already exists"


@pytest.mark.parametrize("body", [
    {"username": "ab", "password": TEMP_PASSWORD, "role": "WAREHOUSE"},
    {"username": "สมชาย", "password": TEMP_PASSWORD, "role": "WAREHOUSE"},
    {"username": "has space", "password": TEMP_PASSWORD, "role": "WAREHOUSE"},
    {"username": "_leading", "password": TEMP_PASSWORD, "role": "WAREHOUSE"},
    {"username": "valid_name", "password": TEMP_PASSWORD, "role": "VIEWER"},
    {"username": "valid_name", "password": TEMP_PASSWORD, "role": "WAREHOUSE", "is_active": False},
])
def test_create_validates_the_body(admin_client, body):
    assert admin_client.post("/api/v1/users", json=body).status_code == 422


@pytest.mark.parametrize("password,message", [
    ("short-pw1", "Password must be at least 10 characters"),
    ("weak_name_x", "Password must not be the same as the username"),
])
def test_create_applies_the_password_policy(admin_client, password, message):
    response = admin_client.post(
        "/api/v1/users", json={"username": "weak_name_x", "password": password, "role": "WAREHOUSE"},
    )
    assert response.status_code == 422
    assert response.json()["message"] == message


# ----------------------------------------------------- admin: update/reset


def test_deactivating_a_user_ends_their_sessions_for_good(admin_client, client, db_session, admin_user):
    user = _make_user(db_session)
    token = _token(client, user.username, TEMP_PASSWORD)

    response = admin_client.patch(f"/api/v1/users/{user.id}", json={"is_active": False})
    assert response.status_code == 200
    assert response.json()["data"]["is_active"] is False
    assert client.get("/api/v1/auth/me", headers=_bearer(token)).status_code == 403
    assert _login(client, user.username, TEMP_PASSWORD).status_code == 403

    assert admin_client.patch(f"/api/v1/users/{user.id}", json={"is_active": True}).status_code == 200
    # Turning the account back on does not bring the old session back.
    assert client.get("/api/v1/auth/me", headers=_bearer(token)).status_code == 401
    assert _login(client, user.username, TEMP_PASSWORD).status_code == 200

    audits = _audits(db_session, user.id, "USER_UPDATE")
    assert [a.description.split(": ", 1)[1] for a in audits] == [
        "deactivated; sessions ended", "activated; sessions ended",
    ]
    assert all(a.username == admin_user.username for a in audits)


def test_changing_a_role_ends_sessions(admin_client, client, db_session):
    user = _make_user(db_session)
    token = _token(client, user.username, TEMP_PASSWORD)
    response = admin_client.patch(f"/api/v1/users/{user.id}", json={"role": "admin"})
    assert response.status_code == 200
    assert response.json()["data"]["role"] == "ADMIN"
    assert client.get("/api/v1/auth/me", headers=_bearer(token)).status_code == 401
    [audit] = _audits(db_session, user.id, "USER_UPDATE")
    assert "role WAREHOUSE -> ADMIN" in audit.description


def test_an_update_that_changes_nothing_keeps_sessions(admin_client, client, db_session):
    user = _make_user(db_session)
    token = _token(client, user.username, TEMP_PASSWORD)
    response = admin_client.patch(f"/api/v1/users/{user.id}", json={"role": "WAREHOUSE", "is_active": True})
    assert response.status_code == 200
    assert client.get("/api/v1/auth/me", headers=_bearer(token)).status_code == 200
    assert _audits(db_session, user.id, "USER_UPDATE") == []


@pytest.mark.parametrize("body", [{}, {"role": "VIEWER"}, {"is_active": "maybe"}, {"username": "x"}])
def test_update_validates_the_body(admin_client, db_session, body):
    user = _make_user(db_session)
    assert admin_client.patch(f"/api/v1/users/{user.id}", json=body).status_code == 422


def test_admins_cannot_change_their_own_role_status_or_reset_themselves(admin_client, admin_user, db_session):
    for body in ({"is_active": False}, {"role": "WAREHOUSE"}):
        response = admin_client.patch(f"/api/v1/users/{admin_user.id}", json=body)
        assert response.status_code == 409
        assert response.json()["message"] == "You cannot change your own role or status"
    response = admin_client.post(f"/api/v1/users/{admin_user.id}/reset-password", json={"new_password": NEW_PASSWORD})
    assert response.status_code == 409
    assert response.json()["message"] == "Use Change password for your own account"
    user = _fresh(db_session, admin_user.id)
    assert (user.is_active, user.role.upper(), user.token_version) == (True, "ADMIN", 0)


def test_unknown_users_are_404(admin_client):
    assert admin_client.patch("/api/v1/users/987654321", json={"is_active": False}).status_code == 404
    assert admin_client.post(
        "/api/v1/users/987654321/reset-password", json={"new_password": NEW_PASSWORD},
    ).status_code == 404


def test_reset_password_sets_a_temporary_password_and_ends_sessions(admin_client, client, db_session, admin_user):
    user = _make_user(db_session, password="users-own-pass-1")
    token = _token(client, user.username, "users-own-pass-1")

    response = admin_client.post(f"/api/v1/users/{user.id}/reset-password", json={"new_password": TEMP_PASSWORD})
    assert response.status_code == 200
    assert response.json()["data"]["must_change_password"] is True
    assert TEMP_PASSWORD not in response.text

    assert client.get("/api/v1/auth/me", headers=_bearer(token)).status_code == 401
    assert _login(client, user.username, "users-own-pass-1").status_code == 401
    temp = _token(client, user.username, TEMP_PASSWORD)
    assert client.get("/api/v1/warehouses", headers=_bearer(temp)).status_code == 403

    [audit] = _audits(db_session, user.id, "USER_PASSWORD_RESET")
    assert audit.username == admin_user.username
    assert TEMP_PASSWORD not in audit.description


def test_reset_password_applies_the_policy(admin_client, db_session):
    user = _make_user(db_session)
    response = admin_client.post(f"/api/v1/users/{user.id}/reset-password", json={"new_password": "tiny"})
    assert response.status_code == 422
    assert response.json()["message"] == "Password must be at least 10 characters"
    assert _fresh(db_session, user.id).token_version == 0


def test_warehouse_users_cannot_manage_users(warehouse_client, warehouse_user):
    assert warehouse_client.get("/api/v1/users").status_code == 403
    assert warehouse_client.post(
        "/api/v1/users", json={"username": "sneaky_admin", "password": TEMP_PASSWORD, "role": "ADMIN"},
    ).status_code == 403
    assert warehouse_client.patch(f"/api/v1/users/{warehouse_user.id}", json={"role": "ADMIN"}).status_code == 403


# ------------------------------------------------------------ last admin


def test_an_admin_who_lost_admin_rights_meanwhile_is_refused(db_session):
    actor = _make_user(db_session, role="ADMIN")
    target = _make_user(db_session, role="ADMIN")
    stale_actor = db_session.get(User, actor.id)

    other = TestingSessionLocal()
    try:
        other.get(User, actor.id).is_active = False
        other.commit()
    finally:
        other.close()

    with pytest.raises(HTTPException) as refused:
        user_admin_service.update_user(db_session, stale_actor, target.id, UserUpdate(is_active=False))
    assert refused.value.status_code == 403
    db_session.rollback()
    assert _fresh(db_session, target.id).is_active is True


def test_two_admins_deactivating_each_other_leave_one_admin(db_session):
    first = _make_user(db_session, role="ADMIN")
    second = _make_user(db_session, role="ADMIN")
    pairs = [(first.id, second.id), (second.id, first.id)]
    start = threading.Barrier(2)
    outcomes: list[str] = []

    def act(actor_id: int, target_id: int) -> None:
        db = TestingSessionLocal()
        try:
            actor = db.get(User, actor_id)
            start.wait()
            user_admin_service.update_user(db, actor, target_id, UserUpdate(is_active=False))
            outcomes.append("ok")
        except HTTPException as exc:
            db.rollback()
            outcomes.append(str(exc.status_code))
        finally:
            db.close()

    threads = [threading.Thread(target=act, args=pair) for pair in pairs]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert sorted(outcomes) == ["403", "ok"]
    db_session.expire_all()
    active = [db_session.get(User, user_id).is_active for user_id in (first.id, second.id)]
    assert sorted(active) == [False, True]


# ------------------------------------------------------------ rate limit


@pytest.fixture
def rate_limited():
    os.environ["RATE_LIMIT_TEST_ENABLED"] = "1"
    reset_rate_limit_state()
    yield
    os.environ.pop("RATE_LIMIT_TEST_ENABLED", None)
    reset_rate_limit_state()


def test_change_password_is_throttled_in_its_own_bucket(client, admin_user, rate_limited):
    token = _token(client, admin_user.username, ADMIN_PASSWORD)
    codes = [
        client.post(
            "/api/v1/auth/change-password",
            headers=_bearer(token),
            json={"current_password": f"guess-{n}", "new_password": NEW_PASSWORD},
        ).status_code
        for n in range(7)
    ]
    assert codes[:5] == [400] * 5
    assert codes[5:] == [429, 429]
    # Sign-in has its own allowance: 1 used above, so it still works.
    assert _login(client, admin_user.username, ADMIN_PASSWORD).status_code == 200


# ------------------------------------------------------ break-glass script


def _run_script(args, answers, capsys):
    from scripts.set_password import main

    replies = iter(answers)
    code = main(args, prompt=lambda _label: next(replies))
    out = capsys.readouterr()
    return code, out.out + out.err


def test_set_password_script_sets_the_password_and_ends_sessions(client, db_session, capsys):
    user = _make_user(db_session, role="ADMIN", must_change=True, active=False)
    code, output = _run_script(["--username", user.username, "--activate"], [NEW_PASSWORD, NEW_PASSWORD], capsys)
    assert code == 0
    assert NEW_PASSWORD not in output

    fresh = _fresh(db_session, user.id)
    assert verify_password(NEW_PASSWORD, fresh.password_hash)
    assert (fresh.is_active, fresh.must_change_password, fresh.token_version) == (True, False, 1)
    [audit] = _audits(db_session, user.id, "PASSWORD_SET_ON_SERVER")
    assert audit.username == "set_password.py"
    assert "account activated" in audit.description
    assert _login(client, user.username, NEW_PASSWORD).status_code == 200


@pytest.mark.parametrize("answers,why", [
    ([NEW_PASSWORD, NEW_PASSWORD + "x"], "differ"),
    (["tiny", "tiny"], "at least 10 characters"),
])
def test_set_password_script_refusals(db_session, capsys, answers, why):
    user = _make_user(db_session)
    code, output = _run_script(["--username", user.username], answers, capsys)
    assert code == 2
    assert why in output
    assert answers[0] not in output
    assert _fresh(db_session, user.id).token_version == 0


def test_set_password_script_refuses_an_unknown_user(capsys):
    code, output = _run_script(["--username", f"nobody_{uuid4().hex[:6]}"], [NEW_PASSWORD, NEW_PASSWORD], capsys)
    assert code == 2
    assert "no user named" in output
