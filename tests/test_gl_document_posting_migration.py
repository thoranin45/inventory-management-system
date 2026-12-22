"""GL1 (o01a00000001): additive posting tables and a guarded downgrade."""
import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.test_general_ledger_migration import N01, _move, _objects
from tests.test_migrations import migration_engine  # noqa: F401

O01 = "o01a00000001"
NEW_TABLES = {"gl_posting_rules", "gl_posting_settings", "gl_postings"}
POSTING = ("INSERT INTO gl_postings (source_type, source_id, description, entry_date, lines, status, problem) "
           "VALUES ('INVOICE', 1, 'x', '2026-12-01', '[]', :status, :problem)")


def test_round_trip_leaves_nothing_behind(migration_engine):  # noqa: F811
    _move(migration_engine, N01)
    before = _objects(migration_engine)
    _move(migration_engine, O01)
    tables, functions = _objects(migration_engine)
    assert tables - before[0] == NEW_TABLES and functions == before[1]
    with migration_engine.connect() as connection:
        for table in NEW_TABLES:  # in particular no settings row: posting is off
            assert connection.scalar(text(f"SELECT count(*) FROM {table}")) == 0
    _move(migration_engine, N01, command.downgrade)
    assert _objects(migration_engine) == before
    _move(migration_engine, O01)


def test_downgrade_refuses_to_lose_the_documents_links(migration_engine):  # noqa: F811
    _move(migration_engine, O01)
    with migration_engine.begin() as connection:
        connection.execute(text(POSTING), {"status": "EMPTY", "problem": None})
    with pytest.raises(RuntimeError, match="gl_postings has rows"):
        _move(migration_engine, N01, command.downgrade)
    assert NEW_TABLES <= _objects(migration_engine)[0]


@pytest.mark.parametrize("status,problem", [("WAITING", None), ("EMPTY", "REFUSED"), ("POSTED", None), ("NOPE", None)])
def test_impossible_states_are_rejected(migration_engine, status, problem):  # noqa: F811
    _move(migration_engine, O01)
    with pytest.raises(IntegrityError), migration_engine.begin() as connection:
        connection.execute(text(POSTING), {"status": status, "problem": problem})
