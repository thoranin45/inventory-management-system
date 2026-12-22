"""p01a00000001: one additive column and table, dropped again by the downgrade."""
import pytest
from alembic import command
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError

from tests.test_general_ledger_migration import _move, _objects
from tests.test_migrations import migration_engine  # noqa: F401

O01, P01 = "o01a00000001", "p01a00000001"
ACCOUNT = "INSERT INTO gl_accounts (code, name_th, account_type, is_group, is_money) VALUES (:code, 'x', :kind, :group, true)"


def _columns(engine):
    with engine.connect() as connection:
        return {column["name"] for column in inspect(connection).get_columns("gl_accounts")}


def test_round_trip_keeps_the_accounts(migration_engine):  # noqa: F811
    _move(migration_engine, O01)
    before, columns = _objects(migration_engine), _columns(migration_engine)
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO gl_accounts (code, name_th, account_type) VALUES ('1101', 'x', 'ASSET')"))
    _move(migration_engine, P01)
    assert _objects(migration_engine)[0] - before[0] == {"gl_quick_entries"}
    assert _columns(migration_engine) - columns == {"is_money"}
    with migration_engine.connect() as connection:
        assert connection.execute(text("SELECT code, is_money FROM gl_accounts")).all() == [("1101", False)]
    _move(migration_engine, O01, command.downgrade)
    assert (_objects(migration_engine), _columns(migration_engine)) == (before, columns)
    _move(migration_engine, P01)


@pytest.mark.parametrize("kind,group", [("LIABILITY", False), ("ASSET", True)])
def test_only_a_posting_asset_account_holds_money(migration_engine, kind, group):  # noqa: F811
    _move(migration_engine, P01)
    with pytest.raises(IntegrityError), migration_engine.begin() as connection:
        connection.execute(text(ACCOUNT), {"code": "1", "kind": kind, "group": group})
