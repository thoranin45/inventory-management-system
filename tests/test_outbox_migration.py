"""I0 (j01a00000001): outbox + webhook tables, additive and reversible."""
import pytest
from alembic import command
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError

from tests.database_support import migration_config
from tests.test_migrations import migration_engine  # noqa: F401

PREVIOUS = "i01a00000001"
J01 = "j01a00000001"


def _move(engine, revision, direction=command.upgrade):
    with engine.begin() as connection:
        direction(migration_config(connection), revision)


def _tables(engine) -> set[str]:
    with engine.connect() as connection:
        return set(inspect(connection).get_table_names())


def test_upgrade_adds_the_tables_and_downgrade_removes_them(migration_engine):
    _move(migration_engine, PREVIOUS)
    assert not {"webhook_endpoints", "outbox_messages"} & _tables(migration_engine)
    _move(migration_engine, J01)
    assert {"webhook_endpoints", "outbox_messages"} <= _tables(migration_engine)
    with migration_engine.begin() as connection:
        connection.execute(text("INSERT INTO users (username, password_hash, role) VALUES ('mig-j01', 'x', 'admin')"))
        endpoint_id = connection.execute(text(
            "INSERT INTO webhook_endpoints (name, url, event_types, created_by_user_id) "
            "VALUES ('n8n', 'https://hooks.example.com/x', ARRAY['invoice.issued'], "
            "(SELECT id FROM users WHERE username = 'mig-j01')) RETURNING id")).scalar_one()
        connection.execute(text(
            "INSERT INTO outbox_messages (channel, event_type, event_id, webhook_endpoint_id, payload) "
            "VALUES ('webhook', 'invoice.issued', gen_random_uuid(), :e, '{}'::jsonb)"), {"e": endpoint_id})
        row = connection.execute(text(
            "SELECT status, attempts, next_attempt_at IS NOT NULL, is_active, secret_version "
            "FROM outbox_messages JOIN webhook_endpoints w ON w.id = webhook_endpoint_id")).one()
    assert tuple(row) == ("PENDING", 0, True, True, 1)
    _move(migration_engine, PREVIOUS, command.downgrade)
    assert not {"webhook_endpoints", "outbox_messages"} & _tables(migration_engine)
    _move(migration_engine, J01)


_USER = "(SELECT id FROM users WHERE username = 'mig-j01-c')"


@pytest.mark.parametrize("sql, constraint", [
    ("INSERT INTO outbox_messages (channel, event_type, event_id, payload) "
     "VALUES ('webhook', 'x', gen_random_uuid(), '{}')", "ck_outbox_messages_webhook_target"),
    ("INSERT INTO outbox_messages (channel, event_type, event_id, payload) "
     "VALUES ('fax', 'x', gen_random_uuid(), '{}')", "ck_outbox_messages_channel"),
    ("INSERT INTO outbox_messages (channel, event_type, event_id, payload, status) "
     "VALUES ('email', 'x', gen_random_uuid(), '{}', 'LOST')", "ck_outbox_messages_status"),
    ("INSERT INTO webhook_endpoints (name, url, event_types, created_by_user_id) "
     f"VALUES ('x', 'https://h.example/x', ARRAY[]::varchar[], {_USER})", "ck_webhook_endpoints_event_types"),
    ("INSERT INTO webhook_endpoints (name, url, event_types, created_by_user_id) "
     f"VALUES ('x', 'file:///etc/passwd', ARRAY['invoice.issued'], {_USER})", "ck_webhook_endpoints_url"),
    ("INSERT INTO webhook_endpoints (name, url, event_types, created_by_user_id) "
     f"VALUES ('x', 'https://u:p@h.example/x', ARRAY['invoice.issued'], {_USER})", "ck_webhook_endpoints_url"),
])
def test_constraints_refuse_bad_rows(migration_engine, sql, constraint):
    _move(migration_engine, J01)
    with migration_engine.begin() as connection:
        connection.execute(text(
            "INSERT INTO users (username, password_hash, role) VALUES ('mig-j01-c', 'x', 'admin') "
            "ON CONFLICT (username) DO NOTHING"))
    with pytest.raises(IntegrityError, match=constraint):
        with migration_engine.begin() as connection:
            connection.execute(text(sql))
