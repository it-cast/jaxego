"""DEC-007 — campos novos de cadastro e login (migration 0051).

Cobre: aceite dos termos gravado no cadastro (entregador e loja), campos opcionais
persistidos, defaults de quem não envia nada, validação do schema e `last_login_at`
preenchido só em login bem-sucedido.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from app.areas.models import AreaAdmin
from app.core.legal import CURRENT_TERMS_VERSION
from app.couriers import service as courier_service
from app.couriers.models import Courier
from app.couriers.schemas import CourierProfileExtrasUpdate, CourierSignupBody
from app.db.mixins import ensure_aware_utc
from app.integrations.receita_stub import ReceitaStubAdapter
from app.merchants import service as merchant_service
from app.merchants.models import Merchant
from app.merchants.schemas import MerchantSignupBody
from app.plans.service import seed_plans_if_missing
from httpx import AsyncClient
from pydantic import ValidationError

from tests.helpers import Seed, login, make_team

COURIER_BASE = {
    "cpf": "390.533.447-05",
    "full_name": "João Entregador",
    "phone_e164": "+5522999990000",
    "email": "joao.novo@example.com",
    "password": "correct-horse-staple-10",
    "vehicle_type": "moto",
    "vehicle_plate": "ABC1D23",
    "consent": True,
}
MERCHANT_BASE = {
    "area_id": 1,
    "account_type": "cnpj",
    "document": "11222333000181",
    "trade_name": "Loja do Bairro",
    "category": "comercio",
    "phone_e164": "+5522999991234",
    "email": "loja.nova@example.com",
    "password": "correct-horse-staple-10",
    "consent": True,
}


async def _courier_body(db_session, seed: Seed, **extra: object) -> CourierSignupBody:
    team = await make_team(db_session, area_id=seed.area_a.id)
    return CourierSignupBody.model_validate(
        {**COURIER_BASE, "area_id": seed.area_a.id, "team_id": team.id, **extra}
    )


def _recente(valor: datetime | None) -> bool:
    return valor is not None and datetime.now(UTC) - ensure_aware_utc(valor) < timedelta(minutes=1)


@pytest.mark.asyncio
async def test_cadastro_entregador_grava_aceite_e_campos_novos(db_session, seed: Seed) -> None:
    body = await _courier_body(
        db_session,
        seed,
        vehicle_model="Honda CG 160",
        vehicle_color="vermelha",
        emergency_contact_name="Maria",
        emergency_contact_phone_e164="+5522988887777",
        whatsapp_opt_in=True,
        referral_source="indicacao",
    )
    result = await courier_service.signup(db_session, body=body)
    courier = await db_session.get(Courier, result.courier_id)
    assert courier.terms_version == CURRENT_TERMS_VERSION
    assert _recente(courier.terms_accepted_at)
    assert courier.vehicle_model == "Honda CG 160"
    assert courier.vehicle_color == "vermelha"
    assert courier.emergency_contact_name == "Maria"
    assert courier.emergency_contact_phone_e164 == "+5522988887777"
    assert courier.whatsapp_opt_in is True
    assert courier.referral_source == "indicacao"
    assert courier.last_login_at is None  # cadastro não é login


@pytest.mark.asyncio
async def test_cadastro_entregador_sem_campos_novos_continua_valendo(
    db_session, seed: Seed
) -> None:
    """O app atual não envia nada disso: o contrato antigo segue aceito."""
    body = await _courier_body(db_session, seed)
    result = await courier_service.signup(db_session, body=body)
    courier = await db_session.get(Courier, result.courier_id)
    assert courier.terms_version == CURRENT_TERMS_VERSION  # aceite é sempre gravado
    assert courier.whatsapp_opt_in is False
    assert courier.vehicle_model is None
    assert courier.daily_goal_cents is None


def test_schema_recusa_origem_desconhecida_e_telefone_fora_do_padrao() -> None:
    base = {**COURIER_BASE, "area_id": 1, "team_id": 1}
    with pytest.raises(ValidationError):
        CourierSignupBody.model_validate({**base, "referral_source": "tiktok"})
    with pytest.raises(ValidationError):
        CourierSignupBody.model_validate({**base, "emergency_contact_phone_e164": "22 98888-7777"})


def test_meta_diaria_tem_limites() -> None:
    ok = CourierProfileExtrasUpdate.model_validate({"daily_goal_cents": 12_000})
    assert ok.daily_goal_cents == 12_000
    with pytest.raises(ValidationError):
        CourierProfileExtrasUpdate.model_validate({"daily_goal_cents": 50})
    # chaves do PATCH legado passam direto, sem virar campo
    extras = CourierProfileExtrasUpdate.model_validate({"full_name": "X", "password": "y"})
    assert extras.model_fields_set == set()


@pytest.mark.asyncio
async def test_cadastro_loja_grava_aceite_e_campos_novos(
    db_session, seed: Seed, geocoding_stub_padua
) -> None:
    await seed_plans_if_missing(db_session)
    await db_session.commit()
    body = MerchantSignupBody.model_validate(
        {
            **MERCHANT_BASE,
            "area_id": seed.area_a.id,
            "legal_name": "Zé Pizzas LTDA",
            "contact_name": "José",
            "expected_monthly_deliveries": 40,
            "pickup_instructions": "Retirar no balcão dos fundos",
            "whatsapp_opt_in": True,
            "referral_source": "menu_certo",
        }
    )
    result = await merchant_service.signup(
        db_session,
        body=body,
        receita=ReceitaStubAdapter(scenario="ativa"),
        geocoding=geocoding_stub_padua,
    )
    merchant = await db_session.get(Merchant, result.merchant_id)
    assert merchant.terms_version == CURRENT_TERMS_VERSION
    assert _recente(merchant.terms_accepted_at)
    assert merchant.legal_name == "Zé Pizzas LTDA"
    assert merchant.contact_name == "José"
    assert merchant.expected_monthly_deliveries == 40
    assert merchant.pickup_instructions == "Retirar no balcão dos fundos"
    assert merchant.whatsapp_opt_in is True
    assert merchant.referral_source == "menu_certo"


@pytest.mark.asyncio
async def test_login_ok_grava_last_login_e_login_errado_nao(
    auth_client: AsyncClient, db_session, seed: Seed
) -> None:
    admin_id = seed.admin_a.id
    assert seed.admin_a.last_login_at is None

    resp = await auth_client.post(
        "/v1/auth/admin/login", json={"email": seed.admin_a.email, "password": "senha-errada-123"}
    )
    assert resp.status_code == 401
    db_session.expire_all()
    assert (await db_session.get(AreaAdmin, admin_id)).last_login_at is None

    await login(auth_client, seed.admin_a.email, seed.password, actor="admin")
    db_session.expire_all()
    assert _recente((await db_session.get(AreaAdmin, admin_id)).last_login_at)
