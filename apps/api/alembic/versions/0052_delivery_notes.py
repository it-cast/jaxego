"""delivery_notes: recados da loja ao entregador na tela da entrega (layout v4)

Revision ID: 0052
Revises: 0051
Create Date: 2026-11-22
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0052"
down_revision = "0051"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "delivery_notes",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column(
            "area_id",
            sa.BigInteger(),
            sa.ForeignKey("areas.id", ondelete="RESTRICT", onupdate="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "delivery_id",
            sa.BigInteger(),
            sa.ForeignKey("deliveries.id", ondelete="CASCADE", onupdate="RESTRICT"),
            nullable=False,
        ),
        sa.Column("merchant_id", sa.BigInteger(), nullable=False),
        sa.Column("author", sa.String(12), nullable=False, server_default="loja"),
        sa.Column("body", sa.String(200), nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_delivery_notes_area_id", "delivery_notes", ["area_id"])
    op.create_index("ix_delivery_notes_delivery_id", "delivery_notes", ["delivery_id"])


def downgrade() -> None:
    op.drop_index("ix_delivery_notes_delivery_id", table_name="delivery_notes")
    op.drop_index("ix_delivery_notes_area_id", table_name="delivery_notes")
    op.drop_table("delivery_notes")
