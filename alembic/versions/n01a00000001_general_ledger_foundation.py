"""GL0: general ledger foundation (chart of accounts, fiscal years, journal).

Additive only: five new tables and the triggers that protect them. No account
is created here; an admin starts the chart from the template on the page (or
by hand), so a database that does not use the ledger stays empty.

The database itself keeps the two rules that must never break, whichever code
writes to it:

* A POSTED entry never changes. Its row can't be updated or deleted and its
  lines can't be added to, updated or deleted. It is corrected by a second
  entry that reverses it.
* A POSTED entry balances. When the transaction commits, its lines must add up
  to the same debit and credit, equal to ``total``, and its date must be inside
  its accounting period. It can't be posted into a CLOSED period.

Downgrade is guarded: it refuses once an account or a journal entry exists,
because dropping the tables would destroy accounting records.

Revision ID: n01a00000001
Revises: m01a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "n01a00000001"
down_revision = "m01a00000001"
branch_labels = None
depends_on = None

_NOW = sa.text("now()")

_GUARD_ENTRY = """
CREATE FUNCTION gl_guard_journal_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' AND OLD.status = 'POSTED' THEN
        RAISE EXCEPTION 'Journal entry % is posted and cannot be changed or deleted', OLD.entry_number
            USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    IF NEW.status = 'POSTED' AND NOT EXISTS (
        SELECT 1 FROM accounting_periods p WHERE p.id = NEW.period_id AND p.status = 'OPEN'
    ) THEN
        RAISE EXCEPTION 'Journal entry % cannot be posted: its accounting period is not open', NEW.entry_number
            USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
END $$
"""

_GUARD_LINE = """
CREATE FUNCTION gl_guard_journal_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (TG_OP <> 'INSERT' AND EXISTS (
            SELECT 1 FROM journal_entries e WHERE e.id = OLD.journal_entry_id AND e.status = 'POSTED'))
       OR (TG_OP <> 'DELETE' AND EXISTS (
            SELECT 1 FROM journal_entries e WHERE e.id = NEW.journal_entry_id AND e.status = 'POSTED')) THEN
        RAISE EXCEPTION 'The lines of a posted journal entry cannot be changed'
            USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END $$
"""

_CHECK_BALANCE = """
CREATE FUNCTION gl_check_journal_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    checked_id integer;
    entry record;
    debits numeric;
    credits numeric;
BEGIN
    IF TG_TABLE_NAME = 'journal_entries' THEN
        checked_id := NEW.id;
    ELSIF TG_OP = 'DELETE' THEN
        checked_id := OLD.journal_entry_id;
    ELSE
        checked_id := NEW.journal_entry_id;
    END IF;
    SELECT e.entry_number, e.total, e.entry_date BETWEEN p.start_date AND p.end_date AS in_period
      INTO entry
      FROM journal_entries e JOIN accounting_periods p ON p.id = e.period_id
     WHERE e.id = checked_id AND e.status = 'POSTED';
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    SELECT coalesce(sum(l.debit), 0), coalesce(sum(l.credit), 0) INTO debits, credits
      FROM journal_lines l WHERE l.journal_entry_id = checked_id;
    IF debits <> credits OR debits <> entry.total THEN
        RAISE EXCEPTION 'Journal entry % does not balance: debit %, credit %, total %',
            entry.entry_number, debits, credits, entry.total
            USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT entry.in_period THEN
        RAISE EXCEPTION 'Journal entry % is dated outside its accounting period', entry.entry_number
            USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NULL;
END $$
"""


def _timestamp(name: str, nullable: bool = False):
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable, server_default=None if nullable else _NOW)


def upgrade() -> None:
    op.create_table(
        "gl_accounts",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("code", sa.String(20), nullable=False),
        sa.Column("name_th", sa.String(200), nullable=False),
        sa.Column("name_en", sa.String(200), nullable=True),
        sa.Column("account_type", sa.String(16), nullable=False),
        sa.Column("parent_id", sa.Integer(), nullable=True),
        sa.Column("is_group", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("description", sa.Text(), nullable=True),
        _timestamp("created_at"),
        _timestamp("updated_at"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("code", name="uq_gl_accounts_code"),
        sa.ForeignKeyConstraint(["parent_id"], ["gl_accounts.id"], name="fk_gl_accounts_parent"),
        sa.CheckConstraint("code ~ '^[0-9]{1,12}(-[0-9]{1,6})?$'", name="ck_gl_accounts_code_format"),
        sa.CheckConstraint(
            "account_type = 'ASSET' OR account_type = 'LIABILITY' OR account_type = 'EQUITY' "
            "OR account_type = 'REVENUE' OR account_type = 'EXPENSE'",
            name="ck_gl_accounts_account_type"),
        sa.CheckConstraint("parent_id IS NULL OR parent_id <> id", name="ck_gl_accounts_parent_not_self"),
    )
    op.create_index("ix_gl_accounts_parent_id", "gl_accounts", ["parent_id"])

    op.create_table(
        "fiscal_years",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(40), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=False),
        _timestamp("created_at"),
        sa.Column("created_by_user_id", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("name", name="uq_fiscal_years_name"),
        sa.UniqueConstraint("start_date", name="uq_fiscal_years_start_date"),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["users.id"], name="fk_fiscal_years_created_by"),
        sa.CheckConstraint("end_date > start_date", name="ck_fiscal_years_dates"),
    )

    op.create_table(
        "accounting_periods",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("fiscal_year_id", sa.Integer(), nullable=False),
        sa.Column("period_no", sa.SmallInteger(), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(8), nullable=False, server_default="OPEN"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("fiscal_year_id", "period_no", name="uq_accounting_periods_year_no"),
        sa.UniqueConstraint("start_date", name="uq_accounting_periods_start_date"),
        sa.ForeignKeyConstraint(["fiscal_year_id"], ["fiscal_years.id"], name="fk_accounting_periods_fiscal_year",
                                ondelete="CASCADE"),
        sa.CheckConstraint("period_no >= 1 AND period_no <= 12", name="ck_accounting_periods_period_no_range"),
        sa.CheckConstraint("end_date > start_date", name="ck_accounting_periods_dates"),
        sa.CheckConstraint("status = 'OPEN' OR status = 'CLOSED'", name="ck_accounting_periods_status"),
    )

    op.create_table(
        "journal_entries",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("entry_number", sa.String(20), nullable=True),
        sa.Column("status", sa.String(8), nullable=False, server_default="DRAFT"),
        sa.Column("entry_date", sa.Date(), nullable=False),
        sa.Column("period_id", sa.Integer(), nullable=False),
        sa.Column("source_type", sa.String(32), nullable=False),
        sa.Column("source_id", sa.Integer(), nullable=True),
        sa.Column("description", sa.String(500), nullable=False),
        sa.Column("total", sa.Numeric(14, 2), nullable=False),
        sa.Column("reverses_entry_id", sa.Integer(), nullable=True),
        _timestamp("created_at"),
        sa.Column("created_by_user_id", sa.Integer(), nullable=False),
        _timestamp("posted_at", nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("entry_number", name="uq_journal_entries_entry_number"),
        sa.UniqueConstraint("reverses_entry_id", name="uq_journal_entries_reverses_entry"),
        sa.ForeignKeyConstraint(["period_id"], ["accounting_periods.id"], name="fk_journal_entries_period"),
        sa.ForeignKeyConstraint(["reverses_entry_id"], ["journal_entries.id"],
                                name="fk_journal_entries_reverses_entry"),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["users.id"], name="fk_journal_entries_created_by"),
        sa.CheckConstraint("status = 'DRAFT' OR status = 'POSTED'", name="ck_journal_entries_status"),
        sa.CheckConstraint("(status = 'DRAFT') = (entry_number IS NULL)", name="ck_journal_entries_number_iff_posted"),
        sa.CheckConstraint("(status = 'DRAFT') = (posted_at IS NULL)", name="ck_journal_entries_posted_at_iff_posted"),
        sa.CheckConstraint("total > 0", name="ck_journal_entries_total_positive"),
        sa.CheckConstraint("source_type ~ '^[A-Z][A-Z_]{1,31}$'", name="ck_journal_entries_source_type_format"),
        sa.CheckConstraint("reverses_entry_id IS NULL OR reverses_entry_id <> id",
                           name="ck_journal_entries_reverses_other"),
    )
    op.create_index("uq_journal_entries_source", "journal_entries", ["source_type", "source_id"], unique=True,
                    postgresql_where=sa.text("source_id IS NOT NULL AND reverses_entry_id IS NULL"))
    op.create_index("ix_journal_entries_entry_date", "journal_entries", ["entry_date", "id"])
    op.create_index("ix_journal_entries_period_id", "journal_entries", ["period_id"])

    op.create_table(
        "journal_lines",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("journal_entry_id", sa.Integer(), nullable=False),
        sa.Column("line_no", sa.SmallInteger(), nullable=False),
        sa.Column("account_id", sa.Integer(), nullable=False),
        sa.Column("debit", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0")),
        sa.Column("credit", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0")),
        sa.Column("description", sa.String(300), nullable=True),
        sa.Column("customer_id", sa.Integer(), nullable=True),
        sa.Column("supplier_id", sa.Integer(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("journal_entry_id", "line_no", name="uq_journal_lines_entry_line"),
        sa.ForeignKeyConstraint(["journal_entry_id"], ["journal_entries.id"], name="fk_journal_lines_entry",
                                ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["account_id"], ["gl_accounts.id"], name="fk_journal_lines_account"),
        sa.ForeignKeyConstraint(["customer_id"], ["customers.id"], name="fk_journal_lines_customer"),
        sa.ForeignKeyConstraint(["supplier_id"], ["suppliers.id"], name="fk_journal_lines_supplier"),
        sa.CheckConstraint("line_no >= 1", name="ck_journal_lines_line_no_positive"),
        sa.CheckConstraint("(debit > 0 AND credit = 0) OR (debit = 0 AND credit > 0)",
                           name="ck_journal_lines_one_side"),
        sa.CheckConstraint("customer_id IS NULL OR supplier_id IS NULL", name="ck_journal_lines_one_party"),
    )
    op.create_index("ix_journal_lines_account_id", "journal_lines", ["account_id"])
    op.create_index("ix_journal_lines_customer_id", "journal_lines", ["customer_id"],
                    postgresql_where=sa.text("customer_id IS NOT NULL"))
    op.create_index("ix_journal_lines_supplier_id", "journal_lines", ["supplier_id"],
                    postgresql_where=sa.text("supplier_id IS NOT NULL"))

    op.execute(_GUARD_ENTRY)
    op.execute(_GUARD_LINE)
    op.execute(_CHECK_BALANCE)
    op.execute("CREATE TRIGGER trg_journal_entries_guard BEFORE INSERT OR UPDATE OR DELETE ON journal_entries "
               "FOR EACH ROW EXECUTE FUNCTION gl_guard_journal_entry()")
    op.execute("CREATE TRIGGER trg_journal_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON journal_lines "
               "FOR EACH ROW EXECUTE FUNCTION gl_guard_journal_line()")
    op.execute("CREATE CONSTRAINT TRIGGER trg_journal_entries_balance AFTER INSERT OR UPDATE ON journal_entries "
               "DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gl_check_journal_balance()")
    op.execute("CREATE CONSTRAINT TRIGGER trg_journal_lines_balance AFTER INSERT OR UPDATE OR DELETE ON journal_lines "
               "DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gl_check_journal_balance()")


def downgrade() -> None:
    connection = op.get_bind()
    for table in ("journal_entries", "gl_accounts"):
        if connection.execute(sa.text(f"SELECT EXISTS (SELECT 1 FROM {table})")).scalar():
            raise RuntimeError(
                f"Refusing to downgrade: {table} has rows. Dropping the ledger tables would destroy accounting "
                "records; restore a backup taken before the upgrade instead.")
    # Triggers go with their tables.
    for table in ("journal_lines", "journal_entries", "accounting_periods", "fiscal_years", "gl_accounts"):
        op.drop_table(table)
    for function in ("gl_check_journal_balance", "gl_guard_journal_line", "gl_guard_journal_entry"):
        op.execute(f"DROP FUNCTION {function}()")
