"""Go-live G2: password management columns on ``users``.

Additive only. Existing rows get ``token_version = 0`` (tokens issued before
this revision carry no version and count as 0, so nobody is signed out by the
upgrade), ``must_change_password = false`` and no ``password_changed_at``.

Downgrade drops the three columns; nothing else depends on them.

Revision ID: g01a00000001
Revises: f05a00000001
"""
from alembic import op
import sqlalchemy as sa

revision = "g01a00000001"
down_revision = "f05a00000001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("token_version", sa.Integer(), nullable=False, server_default=sa.text("0")),
    )
    op.add_column(
        "users",
        sa.Column("must_change_password", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column(
        "users",
        sa.Column("password_changed_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("users", "password_changed_at")
    op.drop_column("users", "must_change_password")
    op.drop_column("users", "token_version")
