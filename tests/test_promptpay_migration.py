"""I3 (m01a00000001): company_profile.promptpay_id. Additive and reversible."""
from alembic import command
from sqlalchemy import inspect, text

from tests.database_support import migration_config
from tests.test_migrations import migration_engine  # noqa: F401

PREVIOUS = "l01a00000001"
M01 = "m01a00000001"


def _move(engine, revision, direction=command.upgrade):
    with engine.begin() as connection:
        direction(migration_config(connection), revision)


def _columns(engine):
    with engine.connect() as connection:
        return {c["name"] for c in inspect(connection).get_columns("company_profile")}


def test_existing_profile_gets_no_promptpay_and_downgrade_removes_it(migration_engine):
    _move(migration_engine, PREVIOUS)
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO company_profile (id, legal_name_th) VALUES (1, 'mig-m01')"))
    _move(migration_engine, M01)
    assert "promptpay_id" in _columns(migration_engine)
    with migration_engine.begin() as connection:
        assert connection.execute(text(
            "SELECT legal_name_th, promptpay_id FROM company_profile WHERE id = 1")).one() == ("mig-m01", None)
        connection.execute(text("UPDATE company_profile SET promptpay_id = '0812345678' WHERE id = 1"))
    _move(migration_engine, PREVIOUS, command.downgrade)
    assert "promptpay_id" not in _columns(migration_engine)
    with migration_engine.begin() as connection:
        assert connection.execute(text("SELECT legal_name_th FROM company_profile WHERE id = 1")).scalar() == "mig-m01"
