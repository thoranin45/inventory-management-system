"""s01a00000001: two empty columns; a slip has both its bank and its reference, or neither."""
import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.test_attachments_migration import INSERT, _seed
from tests.test_general_ledger_migration import _move
from tests.test_migrations import migration_engine  # noqa: F401

R01, S01 = "r01a00000001", "s01a00000001"
COLUMNS = ("SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema() "
           "AND table_name = 'document_attachments' AND column_name LIKE 'slip_%'")


def test_files_survive_the_round_trip(migration_engine):  # noqa: F811
    _move(migration_engine, R01)
    with migration_engine.begin() as connection:
        connection.execute(text(INSERT), _seed(connection))
    _move(migration_engine, S01)
    with migration_engine.begin() as connection:
        assert connection.execute(text("SELECT slip_bank, slip_reference FROM document_attachments")).one() == (None, None)
        connection.execute(text("UPDATE document_attachments SET slip_bank = '014', slip_reference = 'REF123456'"))
    with pytest.raises(IntegrityError, match="slip_complete"), migration_engine.begin() as connection:
        connection.execute(text("UPDATE document_attachments SET slip_bank = NULL"))
    _move(migration_engine, R01, command.downgrade)
    with migration_engine.connect() as connection:
        assert connection.execute(text(COLUMNS)).scalar_one() == 0
        assert connection.execute(text("SELECT count(*) FROM document_attachments")).scalar_one() == 1
    _move(migration_engine, S01)
