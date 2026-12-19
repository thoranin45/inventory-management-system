"""The read-only pre-check for PostgreSQL minor upgrades (docs/deployment.md).

18.6 / 18.7 ask to REINDEX GIN, GiST, btree_gist, ltree, pg_trgm and bpchar
btree indexes. The schema has none, so the upgrade needs no REINDEX; this test
keeps it that way (or makes a new migration say so), and proves the query does
find such indexes when they exist.
"""
from pathlib import Path

from sqlalchemy import text

PRECHECK = (Path(__file__).resolve().parents[1] / "scripts" / "pg_reindex_precheck.sql").read_text(
    encoding="utf-8"
)


def test_migrated_schema_has_no_index_that_needs_reindex(db_session):
    rows = db_session.execute(text(PRECHECK)).all()
    assert rows == []


def test_precheck_finds_gin_and_bpchar_indexes(db_session):
    db_session.execute(text("CREATE TABLE precheck_probe (code char(3), doc jsonb)"))
    db_session.execute(text("CREATE INDEX precheck_probe_code ON precheck_probe (code)"))
    db_session.execute(text("CREATE INDEX precheck_probe_doc ON precheck_probe USING gin (doc)"))
    try:
        found = {(row.index_name, row.access_method) for row in db_session.execute(text(PRECHECK))}
    finally:
        db_session.rollback()  # DDL is transactional: the probe table goes away
    assert found == {("precheck_probe_code", "btree"), ("precheck_probe_doc", "gin")}
