"""Comprovação por código do cliente (layout v4, frente D).

POST /v1/courier/deliveries/{id}/confirm-code: código certo → ENTREGUE → FINALIZADA na
hora; errado → 422 `detail=codigo_invalido` com contador persistido; 5 erradas → 429;
outro entregador → 404; fora de COLETADA → 409. Em `proof_method == "code"` a foto de
entrega é recusada. O código nunca aparece para o entregador nem em log.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass

import pytest
import pytest_asyncio
from app.areas.models import Area
from app.core.security import hash_password
from app.couriers.models import Courier
from app.db.session import get_session
from app.deliveries.models import Delivery, new_confirmation_code
from app.dispatch.dependencies import CourierScope, courier_scope
from app.merchants.models import Merchant
from app.neighborhoods.models import Neighborhood
from app.proofs.code import CODE_MAX_ATTEMPTS, CodeRequiredError
from app.proofs.models import DeliveryProof
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from tests.helpers import make_team


@dataclass
class CodeSeed:
    area_id: int
    delivery_id: int
    courier_id: int
    other_courier_id: int
    code: str


@pytest_asyncio.fixture
async def code_seed(session_factory: async_sessionmaker[AsyncSession]) -> CodeSeed:
    async with session_factory() as s:
        area = Area(codename="padua-code", name="Pádua", config={})
        s.add(area)
        await s.flush()
        nbhd = Neighborhood(area_id=area.id, name="Centro", is_informal=False)
        s.add(nbhd)
        merchant = Merchant(
            area_id=area.id,
            account_type="cnpj",
            document="11222333000181",
            trade_name="Pizzaria do Zé",
            category="restaurante",
            phone_e164="+5522999991111",
            email="loja@example.com",
            status="active",
        )
        s.add(merchant)
        await s.flush()
        team = await make_team(s, area_id=area.id)
        couriers = [
            Courier(
                area_id=area.id,
                team_id=team.id,
                password_hash=hash_password("correct-horse-staple-10"),
                cpf=cpf,
                full_name=nome,
                phone_e164=fone,
                email=email,
                kyc_level="simples",
                status="active",
                vehicle_type="moto",
                is_online=True,
            )
            for cpf, nome, fone, email in (
                ("39053344705", "Marcos", "+5522999990000", "m@example.com"),
                ("52998224725", "Dani", "+5522999990001", "d@example.com"),
            )
        ]
        s.add_all(couriers)
        await s.flush()
        delivery = Delivery(
            area_id=area.id,
            merchant_id=merchant.id,
            courier_id=couriers[0].id,
            state="COLETADA",
            dispatch_mode="direct",
            payment_method="direct",
            proof_method="code",
            pickup_address="Rua do Comércio, 100",
            dropoff_address="Rua Cel. Barbosa, 210",
            dropoff_neighborhood_id=nbhd.id,
            fee_cents=0,
            items_quantity=1,
            public_token="01HZ0CODESEED0000000000000",
            origin="manual",
        )
        s.add(delivery)
        await s.commit()
        return CodeSeed(
            area_id=area.id,
            delivery_id=delivery.id,
            courier_id=couriers[0].id,
            other_courier_id=couriers[1].id,
            code=delivery.confirmation_code or "",
        )


def _client_as(session_factory, seed: CodeSeed, courier_id: int):
    from app.main import create_app

    async def _session() -> AsyncIterator[AsyncSession]:
        async with session_factory() as s:
            yield s

    async def _scope() -> CourierScope:
        return CourierScope(area_id=seed.area_id, courier_id=courier_id, user_id=courier_id)

    app = create_app()
    app.dependency_overrides[get_session] = _session
    app.dependency_overrides[courier_scope] = _scope
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")


@pytest.fixture(autouse=True)
def _no_side_effects(monkeypatch) -> None:
    """Fila de payout/notificação fora do teste (Redis/arq)."""

    async def _noop(*args, **kwargs):
        return True

    monkeypatch.setattr("app.workers.payout.enqueue_payout", _noop)
    monkeypatch.setattr("app.notifications.dispatcher.enqueue_notification", _noop)


def _url(seed: CodeSeed) -> str:
    return f"/v1/courier/deliveries/{seed.delivery_id}/confirm-code"


def test_new_confirmation_code_is_four_digits() -> None:
    for _ in range(50):
        code = new_confirmation_code()
        assert len(code) == 4 and code.isdigit()


@pytest.mark.asyncio
async def test_code_generated_on_create(code_seed: CodeSeed) -> None:
    assert len(code_seed.code) == 4 and code_seed.code.isdigit()


@pytest.mark.asyncio
async def test_right_code_delivers_and_finalizes(session_factory, code_seed: CodeSeed) -> None:
    async with _client_as(session_factory, code_seed, code_seed.courier_id) as c:
        resp = await c.post(_url(code_seed), json={"code": code_seed.code})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["state"] == "FINALIZADA"
    assert body["geofence_ok"] is True
    async with session_factory() as s:
        assert (await s.get(Delivery, code_seed.delivery_id)).state == "FINALIZADA"


@pytest.mark.asyncio
async def test_wrong_code_422_and_counter_persists(session_factory, code_seed: CodeSeed) -> None:
    wrong = "0000" if code_seed.code != "0000" else "1111"
    async with _client_as(session_factory, code_seed, code_seed.courier_id) as c:
        r1 = await c.post(_url(code_seed), json={"code": wrong})
        r2 = await c.post(_url(code_seed), json={"code": wrong})
    assert r1.status_code == 422
    assert r1.json()["detail"] == "codigo_invalido"
    assert r1.json()["error"]["attempts_left"] == CODE_MAX_ATTEMPTS - 1
    assert r2.json()["error"]["attempts_left"] == CODE_MAX_ATTEMPTS - 2
    # O código certo nunca vai na resposta do erro.
    assert "confirmation_code" not in r1.text and code_seed.code not in str(
        r1.json()["error"]["message"]
    )
    async with session_factory() as s:
        n = (
            await s.execute(
                select(func.count(DeliveryProof.id)).where(
                    DeliveryProof.delivery_id == code_seed.delivery_id,
                    DeliveryProof.method == "code",
                )
            )
        ).scalar_one()
        assert n == 2
        assert (await s.get(Delivery, code_seed.delivery_id)).state == "COLETADA"


@pytest.mark.asyncio
async def test_five_wrong_then_429_even_with_right_code(
    session_factory, code_seed: CodeSeed
) -> None:
    wrong = "0000" if code_seed.code != "0000" else "1111"
    async with _client_as(session_factory, code_seed, code_seed.courier_id) as c:
        statuses = [
            (await c.post(_url(code_seed), json={"code": wrong})).status_code
            for _ in range(CODE_MAX_ATTEMPTS)
        ]
        locked = await c.post(_url(code_seed), json={"code": code_seed.code})
    assert statuses == [422] * (CODE_MAX_ATTEMPTS - 1) + [429]
    assert locked.status_code == 429
    assert locked.json()["detail"] == "codigo_bloqueado"


@pytest.mark.asyncio
async def test_other_courier_gets_404(session_factory, code_seed: CodeSeed) -> None:
    async with _client_as(session_factory, code_seed, code_seed.other_courier_id) as c:
        resp = await c.post(_url(code_seed), json={"code": code_seed.code})
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_before_pickup_409(session_factory, code_seed: CodeSeed) -> None:
    async with session_factory() as s:
        d = await s.get(Delivery, code_seed.delivery_id)
        d.state = "ACEITA"
        await s.commit()
    async with _client_as(session_factory, code_seed, code_seed.courier_id) as c:
        resp = await c.post(_url(code_seed), json={"code": code_seed.code})
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "codigo_indisponivel"


@pytest.mark.asyncio
async def test_photo_refused_when_store_requires_code(session_factory, code_seed: CodeSeed) -> None:
    from app.proofs.service import submit_photo_proof

    async with session_factory() as s:
        d = await s.get(Delivery, code_seed.delivery_id)
        with pytest.raises(CodeRequiredError):
            await submit_photo_proof(
                s,
                None,  # type: ignore[arg-type] — recusa antes de tocar no storage
                delivery=d,
                actor_user_id=code_seed.courier_id,
                proof_kind="delivery",
                storage_key="proofs/x.jpg",
                client_lat=-21.54,
                client_lng=-42.18,
                refusal_reason=None,
                ip=None,
            )


@pytest.mark.asyncio
async def test_courier_view_has_flag_but_never_the_code(
    session_factory, code_seed: CodeSeed
) -> None:
    from app.couriers.router import _courier_delivery_out

    async with session_factory() as s:
        d = await s.get(Delivery, code_seed.delivery_id)
        out = _courier_delivery_out(d, None)
    assert out.confirmation_required is True
    assert out.proof_method == "code"
    assert "confirmation_code" not in out.model_dump()
