"""Go-live G2 (g01a00000001): additive users columns, reversible."""
from alembic import command
from sqlalchemy import inspect, text

from tests.database_support import migration_config
from tests.test_migrations import migration_engine  # noqa: F401

PREVIOUS = "f05a00000001"
G2 = "g01a00000001"
NEW_COLUMNS = {"token_version", "must_change_password", "password_changed_at"}


def _move(engine, revision, direction=command.upgrade):
    with engine.begin() as connection:
        direction(migration_config(connection), revision)


def _user_columns(engine) -> dict:
    with engine.connect() as connection:
        return {c["name"]: c for c in inspect(connection).get_columns("users")}


def test_upgrade_keeps_existing_users_signed_in(migration_engine):
    _move(migration_engine, PREVIOUS)
    with migration_engine.begin() as connection:
        connection.execute(text(
            "INSERT INTO users (username, password_hash, role) VALUES ('g2-mig', 'x', 'ADMIN')"
        ))
    _move(migration_engine, G2)

    columns = _user_columns(migration_engine)
    assert NEW_COLUMNS <= set(columns)
    assert columns["token_version"]["nullable"] is False
    assert columns["must_change_password"]["nullable"] is False
    assert columns["password_changed_at"]["nullable"] is True
    with migration_engine.connect() as connection:
        row = connection.execute(text(
            "SELECT token_version, must_change_password, password_changed_at FROM users WHERE username = 'g2-mig'"
        )).one()
    # Version 0 matches tokens issued before the upgrade (they carry no "tv").
    assert tuple(row) == (0, False, None)


def test_downgrade_round_trip(migration_engine):
    _move(migration_engine, G2)
    _move(migration_engine, PREVIOUS, command.downgrade)
    assert not NEW_COLUMNS & set(_user_columns(migration_engine))
    _move(migration_engine, G2)
    assert NEW_COLUMNS <= set(_user_columns(migration_engine))
