"""u01a00000001: a holder without a token, and a downgrade that frees those orders."""
import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.test_general_ledger_migration import _move
from tests.test_migrations import migration_engine  # noqa: F401

T01, U01 = "t01a00000001", "u01a00000001"
HOLD = ("UPDATE sales_orders SET fulfillment_claim_epoch = 1, fulfillment_claim_user_id = :u, "
        "fulfillment_claim_phase = 'PICK', fulfillment_claim_acquired_at = now(){token} WHERE so_number = :so")
STATE = ("SELECT so_number, fulfillment_claim_epoch, fulfillment_claim_user_id IS NOT NULL, "
         "fulfillment_claim_token_hash FROM sales_orders ORDER BY so_number")


def test_holders_without_a_token(migration_engine):  # noqa: F811
    _move(migration_engine, T01)
    with migration_engine.begin() as connection:
        user = connection.execute(text("INSERT INTO users (username, password_hash, role) "
                                       "VALUES ('holder-mig', 'x', 'warehouse') RETURNING id")).scalar_one()
        connection.execute(text("INSERT INTO sales_orders (so_number, status, total_amount) "
                                "VALUES ('SO-1', 'PICKING', 0), ('SO-2', 'PICKING', 0), ('SO-3', 'PICKING', 0)"))
    with pytest.raises(IntegrityError, match="claim_complete"), migration_engine.begin() as connection:
        connection.execute(text(HOLD.format(token="")), {"u": user, "so": "SO-1"})

    _move(migration_engine, U01)
    with migration_engine.begin() as connection:
        connection.execute(text(HOLD.format(token="")), {"u": user, "so": "SO-1"})
        connection.execute(text(HOLD.format(token=", fulfillment_claim_token_hash = 'h'")), {"u": user, "so": "SO-2"})
    for bad in ("fulfillment_claim_phase = NULL", "fulfillment_claim_acquired_at = NULL",
                "fulfillment_claim_user_id = NULL"):
        with pytest.raises(IntegrityError, match="claim_complete"), migration_engine.begin() as connection:
            connection.execute(text(f"UPDATE sales_orders SET {bad} WHERE so_number = 'SO-1'"))
    with pytest.raises(IntegrityError, match="claim_complete"), migration_engine.begin() as connection:
        connection.execute(text("UPDATE sales_orders SET fulfillment_claim_token_hash = 'h' WHERE so_number = 'SO-3'"))

    _move(migration_engine, T01, command.downgrade)
    with migration_engine.connect() as connection:
        assert connection.execute(text(STATE)).all() == [
            ("SO-1", 2, False, None), ("SO-2", 1, True, "h"), ("SO-3", 0, False, None)]
    _move(migration_engine, U01)
