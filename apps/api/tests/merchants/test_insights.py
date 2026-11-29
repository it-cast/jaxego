"""Layout v4 — leituras da loja: régua do turno, resumo financeiro e CSV.

Usa o mundo do `delivery_seed` (loja na área A, plano Free, entregador online) e
cria entregas direto no banco para controlar horários e estados.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from app.deliveries.models import Delivery
from app.merchants.insights import ponto_de_virada
from app.plans.models import SubscriptionPlan

from tests.deliveries.conftest import delivery_seed  # noqa: F401 (fixture)
from tests.helpers import bearer, login


def _delivery(seed, *, token: str, state: str = "ENTREGUE", price: int = 700, fee: int = 200,
              created_at: datetime | None = None, merchant_id: int | None = None,
              area_id: int | None = None) -> Delivery:
    now = created_at or datetime.now(UTC)
    return Delivery(
        area_id=area_id or seed.area_a_id,
        merchant_id=merchant_id or seed.merchant_id,
        state=state,
        pickup_address="Rua A, 1",
        dropoff_address="Rua B",
        dropoff_number="200",
        dropoff_neighborhood_id=seed.dropoff_nbhd_id,
        price_cents=price,
        fee_cents=fee,
        public_token=token,
        created_at=now,
        updated_at=now,
        accepted_at=now + timedelta(minutes=1) if state != "CRIADA" else None,
    )


async def _seed_deliveries(session_factory, seed) -> None:
    async with session_factory() as s:
        s.add_all(
            [
                _delivery(seed, token="tok-a1"),
                _delivery(seed, token="tok-a2", price=900),
                _delivery(seed, token="tok-a3", state="CANCELADA"),
                # Outra loja (área B): não pode aparecer.
                _delivery(seed, token="tok-b1", merchant_id=seed.other_merchant_id,
                          area_id=seed.area_b_id),
            ]
        )
        await s.commit()


@pytest.mark.asyncio
async def test_turno_lista_so_da_loja(delivery_seed, auth_client, session_factory) -> None:
    await _seed_deliveries(session_factory, delivery_seed)
    tokens = await login(auth_client, delivery_seed.owner_email, delivery_seed.password)
    resp = await auth_client.get("/v1/merchants/me/turno", headers=bearer(tokens["access_token"]))
    assert resp.status_code == 200, resp.text
    body = resp.json()
    got = {i["public_token"] for i in body["items"]}
    assert got == {"tok-a1", "tok-a2", "tok-a3"}
    assert body["couriers_online"] == 1
    assert body["last_delivery"]["dropoff_address"] == "Rua B"
    # Nada de telefone/endereço completo do destinatário na régua.
    assert "recipient_phone" not in str(body["items"])


@pytest.mark.asyncio
async def test_resumo_financeiro_conta_so_feitas(delivery_seed, auth_client, session_factory) -> None:
    await _seed_deliveries(session_factory, delivery_seed)
    tokens = await login(auth_client, delivery_seed.owner_email, delivery_seed.password)
    resp = await auth_client.get(
        "/v1/merchants/me/financeiro/resumo", headers=bearer(tokens["access_token"])
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["deliveries"] == 2  # a cancelada fica fora
    assert body["fee_total_cents"] == 400
    assert body["freight_total_cents"] == 1600
    assert body["frete_por_bairro"][0]["avg_price_cents"] == 800
    assert body["projected_deliveries"] >= 2
    assert any(p["is_current"] for p in body["plans"])
    pv = body["ponto_de_virada"]
    assert pv is not None and pv["target_plan_code"] == "pro"


@pytest.mark.asyncio
async def test_export_csv(delivery_seed, auth_client, session_factory) -> None:
    await _seed_deliveries(session_factory, delivery_seed)
    tokens = await login(auth_client, delivery_seed.owner_email, delivery_seed.password)
    resp = await auth_client.get(
        "/v1/merchants/me/financeiro/export.csv", headers=bearer(tokens["access_token"])
    )
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/csv")
    text = resp.content.decode("utf-8-sig")
    lines = [ln for ln in text.splitlines() if ln]
    assert lines[0].startswith("Entrega;")
    assert len(lines) == 3  # cabeçalho + 2 entregas feitas
    assert "7,00" in text and "9,00" in text


@pytest.mark.asyncio
async def test_competencia_invalida(delivery_seed, auth_client) -> None:
    tokens = await login(auth_client, delivery_seed.owner_email, delivery_seed.password)
    resp = await auth_client.get(
        "/v1/merchants/me/financeiro/resumo?competencia=2026-13",
        headers=bearer(tokens["access_token"]),
    )
    assert resp.status_code in (400, 422)


@pytest.mark.asyncio
async def test_rota_sem_coordenada_da_loja(delivery_seed, auth_client) -> None:
    tokens = await login(auth_client, delivery_seed.owner_email, delivery_seed.password)
    resp = await auth_client.post(
        "/v1/merchants/me/rota",
        json={
            "dropoff_address": "Rua B",
            "dropoff_number": "200",
            "dropoff_neighborhood_id": delivery_seed.dropoff_nbhd_id,
        },
        headers=bearer(tokens["access_token"]),
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    # A loja do seed não tem lat/lng: sem rota, mas a chamada não falha.
    assert body["store_lat"] is None and body["distance_m"] is None


@pytest.mark.asyncio
async def test_superficie_da_loja_exige_login(delivery_seed, auth_client) -> None:
    resp = await auth_client.get("/v1/merchants/me/turno")
    assert resp.status_code in (401, 403, 404)


def test_ponto_de_virada_calcula() -> None:
    free = SubscriptionPlan(id=1, code="free", name="Básico", price_monthly_cents=0,
                            fee_cents=100, taxa_servico_cents=50)
    pro = SubscriptionPlan(id=2, code="pro", name="Pro", price_monthly_cents=2990,
                           fee_cents=0, taxa_servico_cents=0)
    pv = ponto_de_virada(free, [free, pro], 14)
    assert pv is not None
    assert pv.break_even_count == 20  # ceil(2990 / 150)
    assert pv.remaining == 6 and not pv.reached
    assert ponto_de_virada(pro, [free, pro], 14) is None


# ---------------------------------------------------------------------------
# Conversa da entrega (recados da loja ao entregador)
# ---------------------------------------------------------------------------
async def _entrega(session_factory, seed, token: str, state: str, **kw) -> int:
    async with session_factory() as s:
        d = _delivery(seed, token=token, state=state, **kw)
        s.add(d)
        await s.commit()
        await s.refresh(d)
        return d.id


@pytest.mark.asyncio
async def test_conversa_grava_e_lista(delivery_seed, auth_client, session_factory) -> None:
    did = await _entrega(session_factory, delivery_seed, "tok-c1", "ACEITA")
    tokens = await login(auth_client, delivery_seed.owner_email, delivery_seed.password)
    h = bearer(tokens["access_token"])
    r = await auth_client.post(
        f"/v1/merchants/me/deliveries/{did}/conversa", json={"text": "Ligar ao chegar"}, headers=h
    )
    assert r.status_code == 201
    assert r.json()["author"] == "loja"
    lst = await auth_client.get(f"/v1/merchants/me/deliveries/{did}/conversa", headers=h)
    assert [n["text"] for n in lst.json()] == ["Ligar ao chegar"]


@pytest.mark.asyncio
async def test_conversa_so_com_entregador_a_caminho(
    delivery_seed, auth_client, session_factory
) -> None:
    did = await _entrega(session_factory, delivery_seed, "tok-c2", "CRIADA")
    tokens = await login(auth_client, delivery_seed.owner_email, delivery_seed.password)
    r = await auth_client.post(
        f"/v1/merchants/me/deliveries/{did}/conversa",
        json={"text": "Oi"},
        headers=bearer(tokens["access_token"]),
    )
    assert r.status_code in (400, 422)


@pytest.mark.asyncio
async def test_conversa_de_outra_loja_da_404(delivery_seed, auth_client, session_factory) -> None:
    did = await _entrega(
        session_factory,
        delivery_seed,
        "tok-c3",
        "ACEITA",
        merchant_id=delivery_seed.other_merchant_id,
        area_id=delivery_seed.area_b_id,
    )
    tokens = await login(auth_client, delivery_seed.owner_email, delivery_seed.password)
    h = bearer(tokens["access_token"])
    assert (await auth_client.get(f"/v1/merchants/me/deliveries/{did}/conversa", headers=h)).status_code == 404
    r = await auth_client.post(
        f"/v1/merchants/me/deliveries/{did}/conversa", json={"text": "x"}, headers=h
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_conversa_limite_de_recados(delivery_seed, auth_client, session_factory) -> None:
    did = await _entrega(session_factory, delivery_seed, "tok-c4", "COLETADA")
    tokens = await login(auth_client, delivery_seed.owner_email, delivery_seed.password)
    h = bearer(tokens["access_token"])
    for i in range(20):
        r = await auth_client.post(
            f"/v1/merchants/me/deliveries/{did}/conversa", json={"text": f"n{i}"}, headers=h
        )
        assert r.status_code == 201
    r = await auth_client.post(
        f"/v1/merchants/me/deliveries/{did}/conversa", json={"text": "demais"}, headers=h
    )
    assert r.status_code in (400, 422)


@pytest.mark.asyncio
async def test_linha_da_entrega_e_isolada_por_loja(
    delivery_seed, auth_client, session_factory
) -> None:
    mine = await _entrega(session_factory, delivery_seed, "tok-l1", "ACEITA")
    other = await _entrega(
        session_factory,
        delivery_seed,
        "tok-l2",
        "ACEITA",
        merchant_id=delivery_seed.other_merchant_id,
        area_id=delivery_seed.area_b_id,
    )
    tokens = await login(auth_client, delivery_seed.owner_email, delivery_seed.password)
    h = bearer(tokens["access_token"])
    ok = await auth_client.get(f"/v1/merchants/me/deliveries/{mine}/linha", headers=h)
    assert ok.status_code == 200
    body = ok.json()
    assert body["accepted_at"] is not None and body["coleta"] is None
    nope = await auth_client.get(f"/v1/merchants/me/deliveries/{other}/linha", headers=h)
    assert nope.status_code == 404
