"""App do entregador v4 (frente B): pausa, hoje, corridas, ganhos, simulador, avaliação da
coleta, ajuda e score explicável. SQLite em memória, sem rede.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from app.areas.models import Area, Zona
from app.core.security import hash_password
from app.couriers import v4
from app.couriers.models import Courier, CourierZona
from app.deliveries.models import Delivery
from app.merchants.models import Merchant
from app.neighborhoods.models import Neighborhood
from app.ratings.models import CourierPickupRating
from app.scores import service as score_svc
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from tests.helpers import SENHA_TESTE, bearer, login, make_team

pytestmark = pytest.mark.asyncio

SQUARE = {
    "type": "Polygon",
    "coordinates": [
        [[-42.19, -21.55], [-42.17, -21.55], [-42.17, -21.53], [-42.19, -21.53], [-42.19, -21.55]]
    ],
}


async def _base(s: AsyncSession):
    area = Area(codename="padua", name="Pádua", config={})
    s.add(area)
    await s.flush()
    zona = Zona(area_id=area.id, name="Centro", boundary=SQUARE)
    nbhd = Neighborhood(area_id=area.id, name="Cidade Nova", is_informal=False)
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
    s.add_all([zona, nbhd, merchant])
    await s.flush()
    return area, zona, nbhd, merchant


async def _courier(s: AsyncSession, area_id: int, email: str, cpf: str, **kw) -> Courier:
    team = await make_team(s, area_id=area_id)
    c = Courier(
        area_id=area_id,
        team_id=team.id,
        password_hash=hash_password(SENHA_TESTE),
        cpf=cpf,
        full_name="Marcos Antônio",
        phone_e164="+5522999990000",
        email=email,
        kyc_level="completa",
        status="active",
        vehicle_type="moto",
        **kw,
    )
    s.add(c)
    await s.flush()
    return c


def _delivery(
    area_id,
    merchant_id,
    nbhd_id,
    courier_id,
    *,
    state="FINALIZADA",
    price=800,
    delivered_at=None,
    accepted_at=None,
    zona_id=None,
    distance_m=3000,
    collected=True,
):
    now = datetime.now(UTC)
    return Delivery(
        area_id=area_id,
        merchant_id=merchant_id,
        courier_id=courier_id,
        state=state,
        dispatch_mode="direct",
        payment_method="direct",
        proof_method="photo",
        pickup_address="Rua A, 1",
        dropoff_address="Rua B, 2",
        dropoff_neighborhood_id=nbhd_id,
        distance_m=distance_m,
        price_cents=price,
        fee_cents=0,
        items_quantity=1,
        public_token=f"T{now.timestamp()}{price}{state}"[:26],
        origin="manual",
        zona_id=zona_id,
        accepted_at=accepted_at,
        collected_at=(accepted_at or now) if collected else None,
        delivered_at=delivered_at,
    )


# ---------------------------------------------------------------------------
# Funções puras
# ---------------------------------------------------------------------------
async def test_rank_position_and_centroid() -> None:
    assert v4.rank_position(800, [600, 650, 700, 900]) == 4
    assert v4.rank_position(500, [600, 650]) == 1
    assert v4.rank_position(600, [600, 650]) == 1  # empate fica junto
    lat, lng = v4.polygon_centroid(SQUARE)
    assert round(lat, 2) == -21.54 and round(lng, 2) == -42.18
    assert v4.polygon_centroid(None) is None


async def test_best_slot_picks_richest_window() -> None:
    # Sexta (weekday 4) 19h-22h locais, 4 semanas seguidas
    base = datetime(2026, 11, 27, 22, 30, tzinfo=UTC)  # 19:30 em São Paulo (UTC-3), sexta
    pts = [
        (base - timedelta(days=7 * w) + timedelta(hours=h), 1000)
        for w in range(4)
        for h in range(3)
    ]
    pts.append((datetime(2026, 11, 24, 15, 0, tzinfo=UTC), 500))  # terça, pouco
    slot = v4.best_slot(pts)
    assert slot is not None
    assert slot["weekday"] == 4 and slot["start_hour"] == 19 and slot["end_hour"] == 22
    assert slot["per_hour_cents"] == 1000


async def test_score_levels() -> None:
    assert score_svc.level_for(95, 10) == "diamante"
    assert score_svc.level_for(85, 10) == "ouro"
    assert score_svc.level_for(72, 10) == "prata"
    assert score_svc.level_for(40, 10) == "bronze"
    assert score_svc.level_for(99, 2) == "probation"
    assert score_svc.next_level(87.4) == ("diamante", 2.6)
    assert score_svc.next_level(91) == (None, 0.0)


# ---------------------------------------------------------------------------
# Score explicável
# ---------------------------------------------------------------------------
async def test_score_breakdown_from_deliveries(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    async with session_factory() as s:
        area, zona, nbhd, merchant = await _base(s)
        c = await _courier(s, area.id, "m@example.com", "39053344705")
        now = datetime.now(UTC)
        for i in range(6):
            acc = now - timedelta(days=1, hours=i)
            # 5 no prazo (20 min), 1 atrasada (90 min)
            dur = 20 if i < 5 else 90
            s.add(
                _delivery(
                    area.id,
                    merchant.id,
                    nbhd.id,
                    c.id,
                    accepted_at=acc,
                    delivered_at=acc + timedelta(minutes=dur),
                    price=800 + i,
                )
            )
        await s.commit()
        out = await score_svc.compute_score(s, courier_id=c.id)
    comp = {x["component"]: x for x in out["components"]}
    assert comp["punctuality"]["value"] == round(5 / 6 * 100)
    assert comp["ratings"]["value"] == 100  # sem avaliação: neutro
    assert out["deliveries_in_window"] == 6
    assert out["level"] in {"ouro", "diamante"}
    assert out["week_delta"] < 0  # a atrasada caiu nesta semana
    assert {"avg_stars", "total_ratings"} <= set(out)


# ---------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------
async def _client_login(auth_client, email: str) -> dict:
    data = await login(auth_client, email, SENHA_TESTE, actor="entregador")
    return bearer(data["access_token"])


async def test_today_runs_week_and_pause(auth_client, session_factory) -> None:
    async with session_factory() as s:
        area, zona, nbhd, merchant = await _base(s)
        c = await _courier(
            s,
            area.id,
            "m@example.com",
            "39053344705",
            is_online=True,
            online_since=datetime.now(UTC) - timedelta(hours=2),
            daily_goal_cents=12000,
        )
        now = datetime.now(UTC)
        s.add(
            _delivery(
                area.id,
                merchant.id,
                nbhd.id,
                c.id,
                delivered_at=now - timedelta(minutes=5),
                price=800,
            )
        )
        s.add(
            _delivery(
                area.id,
                merchant.id,
                nbhd.id,
                c.id,
                state="CANCELADA",
                price=600,
                delivered_at=None,
                collected=False,
            )
        )
        await s.commit()
        cid = c.id
    h = await _client_login(auth_client, "m@example.com")

    r = await auth_client.get(f"/v1/couriers/{cid}/today", headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["deliveries"] == 1 and body["earnings_cents"] == 800
    assert body["online_minutes"] >= 119 and body["per_hour_cents"] == 400
    assert body["daily_goal_cents"] == 12000

    r = await auth_client.get(f"/v1/couriers/{cid}/runs?period=today", headers=h)
    assert r.status_code == 200
    runs = r.json()
    assert runs["count"] == 1 and runs["earnings_cents"] == 800
    assert {i["state"] for i in runs["items"]} == {"FINALIZADA", "CANCELADA"}
    assert runs["items"][0]["merchant_trade_name"] == "Pizzaria do Zé"

    r = await auth_client.get(f"/v1/couriers/{cid}/earnings/week", headers=h)
    assert r.status_code == 200
    week = r.json()
    assert len(week["days"]) == 7 and week["total_cents"] == 800

    r = await auth_client.post(f"/v1/couriers/{cid}/pause", json={"minutes": 15}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["is_online"] is False and r.json()["paused_until"]
    prof = (await auth_client.get(f"/v1/couriers/{cid}/profile", headers=h)).json()
    assert prof["paused_until"] is not None and prof["is_online"] is False

    r = await auth_client.post(f"/v1/couriers/{cid}/pause", json={"minutes": 2}, headers=h)
    assert r.status_code == 422


async def test_self_only(auth_client, session_factory) -> None:
    async with session_factory() as s:
        area, *_ = await _base(s)
        await _courier(s, area.id, "a@example.com", "39053344705")
        b = await _courier(s, area.id, "b@example.com", "11144477735")
        await s.commit()
        bid = b.id
    h = await _client_login(auth_client, "a@example.com")
    for path in ("today", "demand", "runs", "earnings/week"):
        r = await auth_client.get(f"/v1/couriers/{bid}/{path}", headers=h)
        assert r.status_code == 404, path
    r = await auth_client.post(f"/v1/couriers/{bid}/help", json={}, headers=h)
    assert r.status_code == 404


async def test_demand_and_simulator(auth_client, session_factory) -> None:
    async with session_factory() as s:
        area, zona, nbhd, merchant = await _base(s)
        me = await _courier(s, area.id, "m@example.com", "39053344705", lat=-21.54, lng=-42.18)
        others = [
            await _courier(s, area.id, f"o{i}@example.com", cpf, is_online=True)
            for i, cpf in enumerate(("11144477735", "52998224725", "86288366757"))
        ]
        for o, preco in zip(others, (600, 700, 900), strict=True):
            s.add(
                CourierZona(
                    area_id=area.id, courier_id=o.id, zona_id=zona.id, ativo=True, preco_cents=preco
                )
            )
        for _ in range(4):
            s.add(
                _delivery(
                    area.id,
                    merchant.id,
                    nbhd.id,
                    None,
                    state="CRIADA",
                    zona_id=zona.id,
                    collected=False,
                )
            )
        await s.commit()
        cid, zid = me.id, zona.id
    h = await _client_login(auth_client, "m@example.com")

    r = await auth_client.get(f"/v1/couriers/{cid}/demand", headers=h)
    assert r.status_code == 200, r.text
    d = r.json()
    z = d["zones"][0]
    assert z["orders_last_hour"] == 4 and z["couriers_online"] == 3
    assert z["distance_m"] is not None and z["distance_m"] < 500
    assert d["suggestion"]["zona_id"] == zid

    r = await auth_client.get(
        f"/v1/couriers/{cid}/pricing/simulate?zona_id={zid}&preco_cents=800", headers=h
    )
    assert r.status_code == 200, r.text
    sim = r.json()
    assert sim["position"] == 3 and sim["total"] == 4 and sim["median_cents"] == 700


async def test_pickup_rating_and_help(auth_client, session_factory) -> None:
    async with session_factory() as s:
        area, zona, nbhd, merchant = await _base(s)
        c = await _courier(
            s,
            area.id,
            "m@example.com",
            "39053344705",
            emergency_contact_name="Maria",
            emergency_contact_phone_e164="+5522988887777",
        )
        d = _delivery(area.id, merchant.id, nbhd.id, c.id, delivered_at=datetime.now(UTC))
        not_collected = _delivery(
            area.id, merchant.id, nbhd.id, c.id, state="ACEITA", collected=False, price=1
        )
        s.add_all([d, not_collected])
        await s.commit()
        cid, did, nid = c.id, d.id, not_collected.id
    h = await _client_login(auth_client, "m@example.com")

    url = f"/v1/couriers/{cid}/deliveries/{did}/pickup-rating"
    assert (await auth_client.get(url, headers=h)).json() is None
    r = await auth_client.post(url, json={"stars": 5, "reasons": ["pronto_na_hora"]}, headers=h)
    assert r.status_code == 201, r.text
    assert (await auth_client.post(url, json={"stars": 4}, headers=h)).status_code == 409
    assert (await auth_client.get(url, headers=h)).json()["stars"] == 5
    bad = await auth_client.post(
        f"/v1/couriers/{cid}/deliveries/{nid}/pickup-rating", json={"stars": 3}, headers=h
    )
    assert bad.status_code == 409
    invalid = await auth_client.post(
        f"/v1/couriers/{cid}/deliveries/{nid}/pickup-rating",
        json={"stars": 3, "reasons": ["xyz"]},
        headers=h,
    )
    assert invalid.status_code == 422

    r = await auth_client.post(
        f"/v1/couriers/{cid}/help", json={"delivery_id": did, "lat": -21.5, "lng": -42.1}, headers=h
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "registered": True,
        "contact_name": "Maria",
        "contact_phone_e164": "+5522988887777",
    }

    async with session_factory() as s:
        rows = (await s.execute(select(CourierPickupRating))).scalars().all()
        assert len(rows) == 1 and rows[0].merchant_id


async def test_offer_context_only_for_open_offer(auth_client, session_factory, monkeypatch) -> None:
    import fakeredis.aioredis
    from app.core import redis as core_redis
    from app.dispatch.offer_state import open_offer

    fake = fakeredis.aioredis.FakeRedis(decode_responses=True)
    monkeypatch.setattr(core_redis, "get_redis_client", lambda: fake)
    async with session_factory() as s:
        area, zona, nbhd, merchant = await _base(s)
        c = await _courier(s, area.id, "m@example.com", "39053344705", lat=-21.5400, lng=-42.1800)
        current = _delivery(
            area.id,
            merchant.id,
            nbhd.id,
            c.id,
            state="COLETADA",
            accepted_at=datetime.now(UTC),
            delivered_at=None,
            price=700,
        )
        current.dropoff_lat, current.dropoff_lng = -21.5450, -42.1800
        offer = _delivery(
            area.id,
            merchant.id,
            nbhd.id,
            None,
            state="CRIADA",
            price=800,
            distance_m=2400,
            collected=False,
        )
        offer.pickup_lat, offer.pickup_lng = (
            -21.5454,
            -42.1800,
        )  # ~600 m de mim, 45 m do destino atual
        s.add_all([current, offer])
        await s.commit()
        cid, oid = c.id, offer.id
    h = await _client_login(auth_client, "m@example.com")
    url = f"/v1/couriers/{cid}/offers/{oid}/context"

    assert (await auth_client.get(url, headers=h)).status_code == 404  # sem oferta aberta
    await open_offer(fake, delivery_id=oid, courier_id=cid, timeout_s=30)
    r = await auth_client.get(url, headers=h)
    assert r.status_code == 200, r.text
    ctx = r.json()
    assert 550 <= ctx["to_pickup_m"] <= 650
    assert ctx["total_m"] == ctx["to_pickup_m"] + 2400
    assert ctx["per_km_cents"] == round(800 / (ctx["total_m"] / 1000))
    assert ctx["fits_route"]["minutes"] == 1
