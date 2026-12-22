"""GL0 (n01a00000001): additive ledger tables, their triggers and a guarded downgrade."""
import pytest
from alembic import command
from sqlalchemy import inspect, text

from tests.database_support import migration_config
from tests.test_migrations import migration_engine  # noqa: F401

PREVIOUS = "m01a00000001"
N01 = "n01a00000001"
NEW_TABLES = {"gl_accounts", "fiscal_years", "accounting_periods", "journal_entries", "journal_lines"}


def _move(engine, revision, direction=command.upgrade):
    with engine.begin() as connection:
        direction(migration_config(connection), revision)


def _objects(engine):
    with engine.connect() as connection:
        tables = set(inspect(connection).get_table_names())
        functions = set(connection.execute(text(
            "SELECT proname FROM pg_proc WHERE pronamespace = current_schema()::regnamespace")).scalars())
        return tables, functions


def test_round_trip_leaves_nothing_behind(migration_engine):
    _move(migration_engine, PREVIOUS)
    before = _objects(migration_engine)
    _move(migration_engine, N01)
    tables, functions = _objects(migration_engine)
    assert tables - before[0] == NEW_TABLES
    assert functions - before[1] == {"gl_guard_journal_entry", "gl_guard_journal_line", "gl_check_journal_balance"}
    with migration_engine.connect() as connection:
        for table in NEW_TABLES:
            assert connection.scalar(text(f"SELECT count(*) FROM {table}")) == 0
    _move(migration_engine, PREVIOUS, command.downgrade)
    assert _objects(migration_engine) == before
    _move(migration_engine, N01)


def test_downgrade_refuses_to_destroy_a_chart(migration_engine):
    _move(migration_engine, N01)
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO gl_accounts (code, name_th, account_type) VALUES ('1', 'x', 'ASSET')"))
    with pytest.raises(RuntimeError, match="gl_accounts has rows"):
        _move(migration_engine, PREVIOUS, command.downgrade)
    assert NEW_TABLES <= _objects(migration_engine)[0]
