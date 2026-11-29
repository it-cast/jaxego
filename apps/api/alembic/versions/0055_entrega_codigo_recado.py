"""entregas: código de confirmação e recado do destinatário (layout v4, frente D)

- deliveries.confirmation_code: 4 dígitos, gerado na criação (default do ORM). As
  entregas ainda em andamento recebem um código no upgrade, para o rastreio e a
  comprovação por código funcionarem sem esperar uma entrega nova.
- deliveries.recipient_note / recipient_note_at: "Avise o entregador" no rastreio
  público (vou_descer | deixar_portaria).
- proof_method ganha os valores `code` e `photo_or_code` — a coluna já é String(16),
  então não há DDL para isso.

Tudo nullable: reversível e sem lock longo.

Revision ID: 0055
Revises: 0054
Create Date: 2026-11-29
"""

from __future__ import annotations

import secrets

import sqlalchemy as sa
from alembic import op

revision = "0055"
down_revision = "0054"
branch_labels = None
depends_on = None

_EM_ANDAMENTO = ("AGENDADA", "AGUARDANDO_PAGAMENTO", "CRIADA", "SEM_RESPOSTA", "ACEITA", "COLETADA")


def upgrade() -> None:
    op.add_column("deliveries", sa.Column("confirmation_code", sa.String(4), nullable=True))
    op.add_column("deliveries", sa.Column("recipient_note", sa.String(24), nullable=True))
    op.add_column(
        "deliveries", sa.Column("recipient_note_at", sa.DateTime(timezone=True), nullable=True)
    )
    conn = op.get_bind()
    deliveries = sa.table(
        "deliveries",
        sa.column("id", sa.BigInteger),
        sa.column("state", sa.String),
        sa.column("confirmation_code", sa.String),
    )
    ids = (
        conn.execute(sa.select(deliveries.c.id).where(deliveries.c.state.in_(_EM_ANDAMENTO)))
        .scalars()
        .all()
    )
    for delivery_id in ids:
        conn.execute(
            deliveries.update()
            .where(deliveries.c.id == delivery_id)
            .values(confirmation_code=f"{secrets.randbelow(10_000):04d}")
        )


def downgrade() -> None:
    op.drop_column("deliveries", "recipient_note_at")
    op.drop_column("deliveries", "recipient_note")
    op.drop_column("deliveries", "confirmation_code")
