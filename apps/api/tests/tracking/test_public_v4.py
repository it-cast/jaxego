"""Rastreio público e detalhe da loja no layout v4 (frente D).

- Código da entrega: só para o portador do link e só em COLETADA.
- Veículo: tipo sempre; cor/modelo/placa só a partir de COLETADA, só as chaves que existem.
- Posição aproximada + previsão em ACEITA/COLETADA.
- "Avise o entregador": POST note só em ACEITA/COLETADA; 404 genérico; aparece para o
  entregador como `recipient_note`.
- GET /v1/deliveries/{id} da loja traz confirmation_code, eta_minutes, courier_position.
- Nada de nome/telefone do entregador no público.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime

import pytest
from app.couriers.models import Courier
from app.db.session import get_session
from app.deliveries.dependencies import StoreScope, merchant_scope
from app.deliveries.models import Delivery
from app.tracking.models import CourierLocation
from app.tracking.public import public_note_limiter, public_tracking_limiter
from app.tracking.serializer import serialize_public
from httpx import ASGITransport, AsyncClient

from tests.tracking.conftest import MakeDelivery


@pytest.fixture(autouse=True)
def _reset_limiters() -> None:
    public_tracking_limiter.reset()
    public_note_limiter.reset()


async def _with_vehicle_and_position(session_factory, delivery: Delivery) -> None:
    async with session_factory() as s:
        courier = await s.get(Courier, delivery.courier_id)
        courier.vehicle_color = "vermelha"
        courier.vehicle_model = "Honda CG 160"
        courier.vehicle_plate = "KXZ1B23"
        d = await s.get(Delivery, delivery.id)
        d.accepted_at = datetime(2026, 1, 1, tzinfo=UTC)
        s.add(
            CourierLocation(
                area_id=delivery.area_id,
                courier_id=delivery.courier_id,
                delivery_id=delivery.id,
                lat=-21.5405,
                lng=-42.1805,
                recorded_at=datetime.now(UTC).replace(microsecond=0),
            )
        )
        await s.commit()


@pytest.mark.asyncio
async def test_code_only_while_coletada(auth_client, make_delivery: MakeDelivery) -> None:
    for state, visible in (("ACEITA", False), ("COLETADA", True), ("ENTREGUE", False)):
        d = await make_delivery(state=state)
        data = (await auth_client.get(f"/v1/public/tracking/{d.public_token}")).json()
        if visible:
            assert data["confirmation_code"] == d.confirmation_code
            assert len(data["confirmation_code"]) == 4
        else:
            assert data["confirmation_code"] is None, state


@pytest.mark.asyncio
async def test_vehicle_details_eta_and_position(
    auth_client, session_factory, make_delivery: MakeDelivery
) -> None:
    d = await make_delivery(state="COLETADA")
    await _with_vehicle_and_position(session_factory, d)
    data = (await auth_client.get(f"/v1/public/tracking/{d.public_token}")).json()
    assert data["courier"] == {
        "vehicle_type": "moto",
        "vehicle_color": "vermelha",
        "vehicle_model": "Honda CG 160",
        "vehicle_plate": "KXZ1B23",
    }
    assert data["courier_position"]["lat"] == round(-21.5405, 3)
    assert data["courier_position"]["updated_at"]
    assert isinstance(data["eta_minutes"], int) and data["eta_minutes"] >= 1
    assert data["merchant_name"] == "Loja"
    assert data["store_position"] == {"lat": -21.54, "lng": -42.18}
    assert data["destination_position"] == {"lat": -21.55, "lng": -42.19}
    blob = json.dumps(data).lower()
    assert "joão" not in blob and "+5522" not in blob


@pytest.mark.asyncio
async def test_vehicle_details_hidden_before_pickup(
    auth_client, session_factory, make_delivery: MakeDelivery
) -> None:
    d = await make_delivery(state="ACEITA")
    await _with_vehicle_and_position(session_factory, d)
    data = (await auth_client.get(f"/v1/public/tracking/{d.public_token}")).json()
    assert data["courier"] == {"vehicle_type": "moto"}
    assert data["eta_minutes"] is not None  # posição → coleta → destino
    assert data["destination_position"] is None  # destino só depois da coleta (RN-013)


def test_payment_due_only_for_pay_on_delivery() -> None:
    base = dict(  # noqa: C408
        state="COLETADA",
        timeline=[],
        eta_seconds=None,
        dropoff_neighborhood_id=1,
        dropoff_address=None,
        dropoff_number=None,
        dropoff_complement=None,
        courier_vehicle_type=None,
        last_lat=None,
        last_lng=None,
    )
    cash = serialize_public(**base, receipt_method="dinheiro", amount_due_cents=5400)
    assert cash["payment"] == {"receipt_method": "dinheiro", "amount_cents": 5400}
    paid = serialize_public(**base, receipt_method="ja_pago", amount_due_cents=5400)
    assert paid["payment"] == {"receipt_method": "ja_pago", "amount_cents": None}


@pytest.mark.asyncio
async def test_note_flow_and_courier_sees_it(
    auth_client, session_factory, make_delivery: MakeDelivery
) -> None:
    d = await make_delivery(state="COLETADA")
    resp = await auth_client.post(
        f"/v1/public/tracking/{d.public_token}/note", json={"kind": "vou_descer"}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["note"] == "vou_descer"
    data = (await auth_client.get(f"/v1/public/tracking/{d.public_token}")).json()
    assert data["note"] == "vou_descer" and data["can_send_note"] is True

    from app.couriers.router import _courier_delivery_out

    async with session_factory() as s:
        out = _courier_delivery_out(await s.get(Delivery, d.id), None)
    assert out.recipient_note == "vou_descer"


@pytest.mark.asyncio
async def test_note_rejected_outside_moving_states(
    auth_client, make_delivery: MakeDelivery
) -> None:
    d = await make_delivery(state="FINALIZADA")
    resp = await auth_client.post(
        f"/v1/public/tracking/{d.public_token}/note", json={"kind": "deixar_portaria"}
    )
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_note_unknown_token_generic_404_and_bad_kind_422(
    auth_client, make_delivery: MakeDelivery
) -> None:
    resp = await auth_client.post(
        "/v1/public/tracking/NOPENOPENOPENOPENOPENOPE00/note", json={"kind": "vou_descer"}
    )
    assert resp.status_code == 404
    d = await make_delivery(state="COLETADA")
    bad = await auth_client.post(
        f"/v1/public/tracking/{d.public_token}/note", json={"kind": "abre_o_portao"}
    )
    assert bad.status_code == 422


@pytest.mark.asyncio
async def test_note_rate_limited(auth_client, make_delivery: MakeDelivery) -> None:
    d = await make_delivery(state="COLETADA")
    codes = [
        (
            await auth_client.post(
                f"/v1/public/tracking/{d.public_token}/note", json={"kind": "vou_descer"}
            )
        ).status_code
        for _ in range(11)
    ]
    assert codes[-1] == 429 and 429 not in codes[:10]


@pytest.mark.asyncio
async def test_store_detail_has_code_eta_and_position(
    session_factory, make_delivery: MakeDelivery
) -> None:
    from app.main import create_app

    d = await make_delivery(state="COLETADA")
    await _with_vehicle_and_position(session_factory, d)

    async def _session() -> AsyncIterator:
        async with session_factory() as s:
            yield s

    async def _scope() -> StoreScope:
        return StoreScope(area_id=d.area_id, merchant_id=d.merchant_id, user_id=d.merchant_id)

    app = create_app()
    app.dependency_overrides[get_session] = _session
    app.dependency_overrides[merchant_scope] = _scope
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as c:
        resp = await c.get(f"/v1/deliveries/{d.id}")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["confirmation_code"] == d.confirmation_code
    assert body["proof_method"] == "photo"
    assert body["courier_position"]["lat"] == -21.5405  # loja vê a posição exata
    assert body["courier_position"]["updated_at"]
    assert body["eta_minutes"] >= 1
