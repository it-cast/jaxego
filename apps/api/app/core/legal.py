"""Versão vigente dos Termos de Uso / Política de Privacidade (DEC-007).

O cadastro grava `terms_version` + `terms_accepted_at` na conta: prova de consentimento
(LGPD art. 8º, §2º — o ônus da prova é do controlador). Ao mudar o texto em
`packages/shared/.../legal-content.ts`, suba esta constante; contas com versão antiga
podem então ser convidadas a aceitar de novo.
"""

from __future__ import annotations

from typing import Literal, get_args

CURRENT_TERMS_VERSION = "2026-11"

# De onde a conta veio (campo opcional do cadastro). Lista fechada: vira filtro no admin.
ReferralSource = Literal[
    "indicacao", "instagram", "whatsapp", "menu_certo", "loja", "panfleto", "outro"
]
REFERRAL_SOURCES: tuple[str, ...] = get_args(ReferralSource)
