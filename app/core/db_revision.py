"""Expected Alembic head the running application code was built against.

``/ready`` compares this to the database's ``alembic_version`` so a deploy
that skipped its migration (or a DB that is ahead of the code) fails the
readiness check instead of serving broken traffic.

Update ``EXPECTED_ALEMBIC_HEAD`` in the same change that adds a migration.
"""
import re

from sqlalchemy import text
from sqlalchemy.engine import URL, Connection, make_url

# Phase 14C: ea1a00000003 (ledger indexes + stock_adjustment_requests
# .stock_transaction_id link) + ea1a00000004 (movement recorded_at_utc)
# V1-H1: eb1a00000001 (sales_return_receipts)
# V1-H3: ec1a00000001 (stock_transactions.remark -> TEXT)
# R5-SAFE.1B: ed1a00000001 (fulfilment claims, attempt receipts, reconciliations)
# P11 B1: ee1a00000001 (audit_logs.recorded_at_utc)
# F0a: ef1a00000001 (company_profile, customer tax fields, document_sequences)
# F1a: f01a00000001 (quotations, quotation_items)
# F2a: f02a00000001 (invoices, adjustment notes, company_profile.default_credit_days)
# F3a: f03a00000001 (payment receipts, billing notes)
# F4a: f04a00000001 (lot/average cost, cost-of-goods-sold snapshot)
# F4b: f05a00000001 (supplier bills, payment vouchers)
# Go-live G2: g01a00000001 (users.token_version, must_change_password, password_changed_at)
# UI pack 3b: h01a00000001 (address parts on customers/suppliers/company_profile, company_logo)
# UI pack 3c: i01a00000001 (address detail parts, purchase order snapshots)
# I0-I3: j01a00000001, k01a00000001, l01a00000001, m01a00000001 (outbox, retail customers, LINE, PromptPay)
# GL0: n01a00000001 (chart of accounts, fiscal years and periods, journal)
# GL1: o01a00000001 (posting rules and setting, one posting per document)
# Everyday entries: p01a00000001 (which accounts hold money, plain-language list)
# Files kept with a document: q01a00000001 (document_attachments)
# Bank statements: r01a00000001 (bank_accounts, bank_statements, bank_transactions)
# Transfer slip references: s01a00000001 (document_attachments.slip_bank, slip_reference)
# Delivery and service lines, invoices without an order: t01a00000001 (invoice_items.item_type)
# One worker per order: u01a00000001 (a fulfilment holder without a claim token)
# Units of a product and of a document line: w01a00000001
# One product on two lines of a sales document, in two units: x01a00000001
# Customer's PO number, promised date, notes, carrier and tracking of a sales order: y01a00000001
# A sales order marked as paid, and files kept with a sales order: z01a00000001
# Orders written in a chat, and the keys they come in with: za1a00000001
# The note a customer adds to a chat order: zb1a00000001
# Sales at the counter, the customer without a name, order prices that include VAT: zc1a00000001
# The products on the buttons of the counter page: zd1a00000001
# Shifts, discounts and refunds at the counter: ze1a00000001
# Products on the LINE order page: zf1a00000001
# The delivery fee of an order, one LINE message per thing told: zg1a00000001
# Slips customers send from the LINE pages: zh1a00000001
# Buyers from LINE, no LINE account for the walk-in customer: zi1a00000001
# Facebook Messenger beside LINE: zj1a00000001
# Employees and pay runs: zk1a00000001
# What is withheld from employees: zl1a00000001
# Forms for the tax and social security offices: zm1a00000001
EXPECTED_ALEMBIC_HEAD = "zm1a00000001"


def current_db_revision(connection: Connection) -> str | None:
    """Read the single row of ``alembic_version``; ``None`` if unmigrated."""
    row = connection.execute(
        text("SELECT version_num FROM alembic_version")
    ).first()
    return row[0] if row else None


# Same "dedicated test database" rule as tests/database_support.validate_test_url.
_TEST_DATABASE_NAME = re.compile(r"(^|[_-])test($|[_-])", re.IGNORECASE)


def migration_target(raw_url: str | None, env: str) -> URL:
    """V1-H5A: validate the database an online ``alembic upgrade`` will touch.

    The target comes only from ``DATABASE_URL`` (app settings), never from
    alembic.ini. Fails closed when it is missing, unparsable, not PostgreSQL,
    the ini placeholder, or when ENV and the database name disagree about
    production vs test. Errors never echo the URL: it carries the password."""
    if not raw_url or not raw_url.strip():
        raise RuntimeError("DATABASE_URL is required for online migrations; alembic.ini is never used")
    try:
        url = make_url(raw_url)
    except Exception:
        raise RuntimeError("DATABASE_URL is not a valid database URL") from None
    if url.get_backend_name() != "postgresql":
        raise RuntimeError(f"migrations require PostgreSQL, not {url.get_backend_name()!r}")
    if not url.database or (url.host or "").endswith(".invalid"):
        raise RuntimeError("DATABASE_URL names no real database (placeholder target)")
    environment = (env or "").strip().lower()
    if environment == "production" and _TEST_DATABASE_NAME.search(url.database):
        raise RuntimeError(f"ENV=production but the target database {url.database!r} is a test database")
    if environment != "production" and "prod" in url.database.lower():
        raise RuntimeError(f"ENV={environment or 'unset'} but the target database {url.database!r} "
                           "looks like production")
    return url


def describe_migration_target(url: URL) -> str:
    """Credential-free identity of a migration target, for operator output."""
    return f"database {url.database!r} on {url.host or 'localhost'}:{url.port or 5432} as {url.username!r}"
