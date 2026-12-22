"""q01a00000001: one additive table; the downgrade refuses to destroy files."""
import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.test_general_ledger_migration import _move, _objects
from tests.test_migrations import migration_engine  # noqa: F401

P01, Q01 = "p01a00000001", "q01a00000001"
INSERT = """
INSERT INTO document_attachments (supplier_bill_id, payment_voucher_id, file_name, content_type, byte_size,
                                  original_size, sha256, content, created_by_user_id)
VALUES (:bill, :voucher, 'x', :kind, 1, 1, 'a', 'x', :user)"""


def _seed(connection) -> dict:
    user = connection.execute(text("INSERT INTO users (username, password_hash, role, is_active) "
                                   "VALUES ('files', 'x', 'ADMIN', true) RETURNING id")).scalar_one()
    supplier = connection.execute(text("INSERT INTO suppliers (supplier_name) VALUES ('x') RETURNING id")).scalar_one()
    bill = connection.execute(text(
        "INSERT INTO supplier_bills (status, supplier_id, credit_days, subtotal, discount_amount, vat_amount, "
        "grand_total, created_by_user_id) VALUES ('DRAFT', :s, 0, 0, 0, 0, 0, :u) RETURNING id"),
        {"s": supplier, "u": user}).scalar_one()
    return {"bill": bill, "voucher": None, "kind": "application/pdf", "user": user}


def test_round_trip_and_a_downgrade_that_would_lose_files(migration_engine):  # noqa: F811
    _move(migration_engine, P01)
    before = _objects(migration_engine)
    _move(migration_engine, Q01)
    assert _objects(migration_engine)[0] - before[0] == {"document_attachments"}
    _move(migration_engine, P01, command.downgrade)
    assert _objects(migration_engine) == before
    _move(migration_engine, Q01)
    with migration_engine.begin() as connection:
        values = _seed(connection)
        connection.execute(text(INSERT), values)
    with pytest.raises(RuntimeError, match="1 attached file"):
        _move(migration_engine, P01, command.downgrade)
    with migration_engine.begin() as connection:  # a deleted draft takes its files along
        connection.execute(text("DELETE FROM supplier_bills WHERE id = :bill"), values)
        assert connection.execute(text("SELECT count(*) FROM document_attachments")).scalar_one() == 0


@pytest.mark.parametrize("wrong", [{"bill": None}, {"voucher": 1}, {"kind": "text/html"}])
def test_one_document_and_a_known_kind_of_file(migration_engine, wrong):  # noqa: F811
    _move(migration_engine, Q01)
    with pytest.raises(IntegrityError), migration_engine.begin() as connection:
        connection.execute(text(INSERT), {**_seed(connection), **wrong})
