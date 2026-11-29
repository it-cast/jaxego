"""layout v4 (frente C): piso por zona, etapa da disputa, área em preparação

- zonas: `piso_cents` (piso do frete da zona; NULL = sem piso próprio) e
  `archived_at` (zona arquivada some do despacho e do mapa, fica no histórico).
- payment_disputes: `stage` — etapa no quadro do admin (aberta, ouvindo, decidida,
  recurso). `status` continua sendo o que o financeiro lê (open/resolved).
- areas: `launch_status` (live | preparing) e `launched_at`. Áreas que já existem
  ficam `live` pelo server_default.

Tudo nullable ou com server_default, sem backfill: reversível e sem lock longo.

Revision ID: 0054
Revises: 0051
Create Date: 2026-11-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0054"
down_revision = "0051"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("zonas", sa.Column("piso_cents", sa.Integer(), nullable=True))
    op.add_column("zonas", sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "payment_disputes",
        sa.Column("stage", sa.String(16), nullable=False, server_default="aberta"),
    )
    op.add_column(
        "areas",
        sa.Column("launch_status", sa.String(16), nullable=False, server_default="live"),
    )
    op.add_column("areas", sa.Column("launched_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("areas", "launched_at")
    op.drop_column("areas", "launch_status")
    op.drop_column("payment_disputes", "stage")
    op.drop_column("zonas", "archived_at")
    op.drop_column("zonas", "piso_cents")
