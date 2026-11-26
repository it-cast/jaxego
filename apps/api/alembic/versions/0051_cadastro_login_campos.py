"""cadastro e login: consentimento persistido, último login e campos novos (DEC-007)

- `last_login_at` em toda tabela de conta (couriers, merchants, teams, area_admins,
  platform_admins) — vem do CredentialsMixin.
- couriers: modelo/cor do veículo, contato de emergência, versão e data do aceite dos
  termos, opt-in de WhatsApp, origem do cadastro, meta diária.
- merchants: razão social, responsável, versão e data do aceite, opt-in de WhatsApp,
  origem do cadastro, entregas/mês estimadas, recado padrão de coleta.

Tudo nullable (ou com server_default), sem backfill: reversível e sem lock longo.
Contas antigas ficam com `terms_version` NULL — o aceite delas não foi gravado na época.

Revision ID: 0051
Revises: 0050
Create Date: 2026-11-21
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0051"
down_revision = "0050"
branch_labels = None
depends_on = None

_CONTAS = ("couriers", "merchants", "teams", "area_admins", "platform_admins")

_COURIER = (
    ("vehicle_model", sa.String(60)),
    ("vehicle_color", sa.String(30)),
    ("emergency_contact_name", sa.String(120)),
    ("emergency_contact_phone_e164", sa.String(20)),
    ("terms_version", sa.String(16)),
    ("terms_accepted_at", sa.DateTime(timezone=True)),
    ("referral_source", sa.String(24)),
    ("daily_goal_cents", sa.Integer()),
)

_MERCHANT = (
    ("legal_name", sa.String(160)),
    ("contact_name", sa.String(120)),
    ("terms_version", sa.String(16)),
    ("terms_accepted_at", sa.DateTime(timezone=True)),
    ("referral_source", sa.String(24)),
    ("expected_monthly_deliveries", sa.Integer()),
    ("pickup_instructions", sa.String(255)),
)


def upgrade() -> None:
    for tabela in _CONTAS:
        op.add_column(tabela, sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True))
    for tabela, colunas in (("couriers", _COURIER), ("merchants", _MERCHANT)):
        for nome, tipo in colunas:
            op.add_column(tabela, sa.Column(nome, tipo, nullable=True))
        op.add_column(
            tabela,
            sa.Column("whatsapp_opt_in", sa.Boolean(), nullable=False, server_default=sa.false()),
        )


def downgrade() -> None:
    for tabela, colunas in (("merchants", _MERCHANT), ("couriers", _COURIER)):
        op.drop_column(tabela, "whatsapp_opt_in")
        for nome, _ in reversed(colunas):
            op.drop_column(tabela, nome)
    for tabela in reversed(_CONTAS):
        op.drop_column(tabela, "last_login_at")
