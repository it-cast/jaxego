"""app do entregador v4: pausa, início do turno online e avaliação da coleta na loja

- couriers.paused_until: "Pausar 15 min" (Rua / oferta sem resposta). Fica offline até
  essa hora; o app volta a ficar online sozinho quando a pausa acaba.
- couriers.online_since: quando o entregador ficou online nesta sessão. Alimenta
  "online há 2 h 14 min" e o ganho por hora online da tela Rua.
- courier_pickup_ratings: o entregador avalia a coleta na loja (1 a 5 + motivos) ao
  terminar a corrida. Uma por entrega. Vai para o admin da área como sinal da loja.

Tudo nullable ou tabela nova: reversível, sem backfill e sem lock longo.

Revision ID: 0053
Revises: 0051 (re-encadeada no merge com as outras frentes do v4)
Create Date: 2026-11-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0053"
down_revision = "0051"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("couriers", sa.Column("paused_until", sa.DateTime(timezone=True), nullable=True))
    op.add_column("couriers", sa.Column("online_since", sa.DateTime(timezone=True), nullable=True))
    op.create_table(
        "courier_pickup_ratings",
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
            sa.ForeignKey("deliveries.id", ondelete="RESTRICT", onupdate="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "courier_id",
            sa.BigInteger(),
            sa.ForeignKey("couriers.id", ondelete="RESTRICT", onupdate="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "merchant_id",
            sa.BigInteger(),
            sa.ForeignKey("merchants.id", ondelete="RESTRICT", onupdate="RESTRICT"),
            nullable=False,
        ),
        sa.Column("stars", sa.Integer(), nullable=False),
        sa.Column("reasons", sa.JSON(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("delivery_id", name="uq_courier_pickup_ratings_delivery_id"),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_unicode_ci",
    )
    op.create_index("ix_courier_pickup_ratings_area_id", "courier_pickup_ratings", ["area_id"])
    op.create_index(
        "ix_courier_pickup_ratings_merchant_id", "courier_pickup_ratings", ["merchant_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_courier_pickup_ratings_merchant_id", table_name="courier_pickup_ratings")
    op.drop_index("ix_courier_pickup_ratings_area_id", table_name="courier_pickup_ratings")
    op.drop_table("courier_pickup_ratings")
    op.drop_column("couriers", "online_since")
    op.drop_column("couriers", "paused_until")
