"""Layout v4 (frente C): torre, zonas (preços, simular, juntar, dividir, piso,
arquivar), pessoas, quadro de disputas e rede de áreas.

SQLite em memória via `auth_client`. Confere escopo de área (404 fora), auditoria
nas mudanças e as regras de etapa da disputa.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
import pytest_asyncio
from app.areas.models import Zona
from app.audit.models import AuditLog
from app.auth.models import PlatformAdmin
from app.core.security import encode_access, hash_password
from app.couriers.models import Courier, CourierZona
from app.deliveries.models import Delivery, Recipient
from app.merchants.models import Merchant
from app.neighborhoods.models import Neighborhood
from app.payments_direct.models import PaymentDispute
from app.ratings.models import CourierRating
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from tests.helpers import Seed, bearer, make_team


def sq(x0: float, y0: float, x1: float, y1: float) -> dict:
    return {
        "type": "Polygon",
        "coordinates": [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]],
    }


@pytest_asyncio.fixture
async def world(session_factory: async_sessionmaker[AsyncSession], seed: Seed) -> dict:
    """Área A com 2 zonas encostadas + 1 sem ninguém, 3 entregadores, 1 loja,
    uma entrega parada há 10 min e uma disputa aberta há 6 dias."""
    now = datetime.now(UTC)
    async with session_factory() as s:
        area_id = seed.area_a.id
        team = await make_team(s, area_id=area_id)
        z_centro = Zona(area_id=area_id, name="Centro", boundary=sq(0, 0, 1, 1), piso_cents=500)
        z_nova = Zona(area_id=area_id, name="Cidade Nova", boundary=sq(1, 0, 2, 1))
        z_aero = Zona(area_id=area_id, name="Aeroporto", boundary=sq(5, 5, 6, 6))
        s.add_all([z_centro, z_nova, z_aero])
        await s.flush()

        couriers = []
        for i, (nome, online) in enumerate(
            [("Marcos Antônio", True), ("Dani Rocha", True), ("Léo Martins", False)]
        ):
            c = Courier(
                area_id=area_id,
                team_id=team.id,
                password_hash=hash_password("x" * 12),
                cpf=f"1234567890{i}",
                full_name=nome,
                phone_e164=f"+552299999000{i}",
                email=f"c{i}@example.com",
                status="active",
                vehicle_type="moto",
                vehicle_plate=f"KXZ1B2{i}",
                is_online=online,
                lat=-21.54,
                lng=-42.18,
                location_at=now,
            )
            s.add(c)
            couriers.append(c)
        await s.flush()
        # Centro: Marcos R$ 6, Dani R$ 4. Cidade Nova: Léo R$ 7. Aeroporto: ninguém.
        s.add_all(
            [
                CourierZona(
                    area_id=area_id,
                    courier_id=couriers[0].id,
                    zona_id=z_centro.id,
                    ativo=True,
                    preco_cents=600,
                ),
                CourierZona(
                    area_id=area_id,
                    courier_id=couriers[1].id,
                    zona_id=z_centro.id,
                    ativo=True,
                    preco_cents=400,
                ),
                CourierZona(
                    area_id=area_id,
                    courier_id=couriers[2].id,
                    zona_id=z_nova.id,
                    ativo=True,
                    preco_cents=700,
                ),
                CourierZona(
                    area_id=area_id,
                    courier_id=couriers[0].id,
                    zona_id=z_nova.id,
                    ativo=False,
                    preco_cents=0,
                ),
            ]
        )

        m = Merchant(
            area_id=area_id,
            account_type="cnpj",
            document="11222333000181",
            trade_name="Lanchonete da Praça",
            category="restaurante",
            phone_e164="+5522999991111",
            email="loja@example.com",
            password_hash=hash_password("x" * 12),
            status="active",
        )
        bairro = Neighborhood(area_id=area_id, name="Ferreira", is_informal=False)
        s.add_all([m, bairro])
        await s.flush()
        r = Recipient(
            area_id=area_id,
            name="Cliente",
            phone_e164="+5522988887777",
            deliveries_count=0,
            refusals_count=0,
        )
        s.add(r)
        await s.flush()

        def delivery(
            token: str, state: str, courier_id: int | None, created: datetime, accepted=None
        ) -> Delivery:
            return Delivery(
                area_id=area_id,
                merchant_id=m.id,
                courier_id=courier_id,
                recipient_id=r.id,
                state=state,
                pickup_address="Rua A, 1",
                dropoff_address="Rua B, 2",
                dropoff_neighborhood_id=bairro.id,
                fee_cents=0,
                items_quantity=1,
                public_token=token,
                created_at=created,
                accepted_at=accepted,
                zona_id=z_nova.id,
            )

        parada = delivery("TOKPARADA00000000000000001", "CRIADA", None, now - timedelta(minutes=10))
        feita = delivery(
            "TOKFEITA000000000000000002",
            "FINALIZADA",
            couriers[0].id,
            now - timedelta(hours=1),
            now - timedelta(hours=1) + timedelta(seconds=40),
        )
        s.add_all([parada, feita])
        await s.flush()
        disputa = PaymentDispute(
            area_id=area_id,
            delivery_id=feita.id,
            courier_id=couriers[0].id,
            status="open",
            reason="Pedido não chegou",
            opened_at=now - timedelta(days=6),
        )
        s.add(disputa)
        s.add(
            CourierRating(
                area_id=area_id,
                delivery_id=feita.id,
                courier_id=couriers[0].id,
                merchant_id=m.id,
                stars=5,
            )
        )
        await s.commit()
        return {
            "area_id": area_id,
            "z_centro": z_centro.id,
            "z_nova": z_nova.id,
            "z_aero": z_aero.id,
            "couriers": [c.id for c in couriers],
            "parada": parada.id,
            "disputa": disputa.id,
        }


def admin_token(seed: Seed, area: str = "a") -> dict:
    adm = seed.admin_a if area == "a" else seed.admin_b
    area_id = seed.area_a.id if area == "a" else seed.area_b.id
    return bearer(encode_access(adm.id, "area_admin", area_id, "admin_area"))


@pytest.mark.asyncio
async def test_torre_lista_o_que_precisa(auth_client: AsyncClient, seed: Seed, world: dict) -> None:
    r = await auth_client.get("/v1/admin/area/torre", headers=admin_token(seed))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["numeros"]["online"] == 2
    assert body["numeros"]["entregas_hoje"] >= 1
    assert body["numeros"]["mediana_aceite_s"] == 40
    tipos = [p["tipo"] for p in body["precisa"]]
    assert tipos[0] == "entrega_parada"
    assert any(
        p["tipo"] == "disputa" and p["dispute_id"] == world["disputa"] for p in body["precisa"]
    )
    aero = [p for p in body["precisa"] if p["tipo"] == "zona_sem_cobertura"]
    assert [p["zona_id"] for p in aero] == [world["z_aero"]]
    assert len(body["faixa"]) == 24
    # Sem PII da loja no payload.
    assert "+5522999991111" not in r.text


@pytest.mark.asyncio
async def test_torre_de_outra_area_nao_ve(
    auth_client: AsyncClient, seed: Seed, world: dict
) -> None:
    r = await auth_client.get("/v1/admin/area/torre", headers=admin_token(seed, "b"))
    assert r.status_code == 200
    assert r.json()["precisa"] == []
    r = await auth_client.get(
        f"/v1/admin/area/zonas/{world['z_centro']}/precos", headers=admin_token(seed, "b")
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_precos_e_simulacao(auth_client: AsyncClient, seed: Seed, world: dict) -> None:
    r = await auth_client.get(
        f"/v1/admin/area/zonas/{world['z_centro']}/precos", headers=admin_token(seed)
    )
    assert r.json() == {
        "zona_id": world["z_centro"],
        "piso_cents": 500,
        "entregadores": 2,
        "menor_cents": 400,
        "mediana_cents": 500,
        "maior_cents": 600,
    }
    r = await auth_client.get(
        f"/v1/admin/area/zonas/{world['z_nova']}/simular?piso_cents=800", headers=admin_token(seed)
    )
    body = r.json()
    assert [x["id"] for x in body["sobem"]] == [world["couriers"][2]]
    # Marcos (6) e Dani (4) cobram menos que 8 no Centro e não atendem a Cidade Nova.
    assert {x["id"] for x in body["atraidos"]} == {world["couriers"][0], world["couriers"][1]}


@pytest.mark.asyncio
async def test_piso_e_arquivar_auditados(
    auth_client: AsyncClient, seed: Seed, world: dict, session_factory
) -> None:
    h = admin_token(seed)
    r = await auth_client.put(
        f"/v1/admin/area/zonas/{world['z_nova']}/piso", json={"piso_cents": 650}, headers=h
    )
    assert r.status_code == 200 and r.json()["piso_cents"] == 650
    r = await auth_client.post(
        f"/v1/admin/area/zonas/{world['z_aero']}/arquivar", json={"arquivada": True}, headers=h
    )
    assert r.json()["archived_at"] is not None
    r = await auth_client.get("/v1/admin/area/torre", headers=h)
    assert all(z["id"] != world["z_aero"] for z in r.json()["zonas"])
    async with session_factory() as s:
        acoes = set((await s.execute(select(AuditLog.action))).scalars())
    assert {"zona.piso.update", "zona.archive"} <= acoes


@pytest.mark.asyncio
async def test_juntar_e_dividir(
    auth_client: AsyncClient, seed: Seed, world: dict, session_factory
) -> None:
    h = admin_token(seed)
    r = await auth_client.post(
        "/v1/admin/area/zonas/juntar",
        json={"zona_a": world["z_centro"], "zona_b": world["z_nova"], "nome": "Centro ampliado"},
        headers=h,
    )
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Centro ampliado"
    async with session_factory() as s:
        assert await s.get(Zona, world["z_nova"]) is None
        # Léo passou para o Centro; a entrega também; Marcos ficou com uma linha só.
        rows = (
            (await s.execute(select(CourierZona).where(CourierZona.zona_id == world["z_centro"])))
            .scalars()
            .all()
        )
        assert {r.courier_id for r in rows} == set(world["couriers"])
        assert (await s.get(Delivery, world["parada"])).zona_id == world["z_centro"]

    linha = {"type": "LineString", "coordinates": [[1.5, -1], [1.5, 2]]}
    r = await auth_client.post(
        f"/v1/admin/area/zonas/{world['z_centro']}/dividir",
        json={"linha": linha, "nome_a": "Centro", "nome_b": "Leste"},
        headers=h,
    )
    assert r.status_code == 200, r.text
    a, b = r.json()
    assert a["name"] == "Centro" and b["name"] == "Leste"
    async with session_factory() as s:
        n = (
            (await s.execute(select(CourierZona).where(CourierZona.zona_id == b["id"])))
            .scalars()
            .all()
        )
        assert len(n) == 3  # nova zona herda a cobertura

    r = await auth_client.post(
        f"/v1/admin/area/zonas/{world['z_aero']}/dividir",
        json={"linha": {"type": "LineString", "coordinates": [[0, 0], [0.1, 0.1]]}},
        headers=h,
    )
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_redespachar_so_entrega_parada(
    auth_client: AsyncClient, seed: Seed, world: dict, monkeypatch
) -> None:
    called: list[int] = []

    async def fake_enqueue(did: int) -> bool:
        called.append(did)
        return True

    monkeypatch.setattr("app.workers.dispatch.enqueue_dispatch", fake_enqueue)
    h = admin_token(seed)
    r = await auth_client.post(f"/v1/admin/area/entregas/{world['parada']}/redespachar", headers=h)
    assert r.status_code == 200 and called == [world["parada"]]
    r = await auth_client.post(
        f"/v1/admin/area/entregas/{world['parada']}/redespachar", headers=admin_token(seed, "b")
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_pessoas_e_nota_semanal(auth_client: AsyncClient, seed: Seed, world: dict) -> None:
    h = admin_token(seed)
    r = await auth_client.get("/v1/admin/area/pessoas/entregadores", headers=h)
    rows = {p["nome"]: p for p in r.json()}
    assert rows["Marcos Antônio"]["nota"] == 5.0
    assert rows["Marcos Antônio"]["corridas_30d"] == 1
    assert rows["Marcos Antônio"]["zonas"] == ["Centro"]
    assert rows["Léo Martins"]["situacao"] == "offline"
    r = await auth_client.get("/v1/admin/area/pessoas/entregadores?busca=KXZ1B21", headers=h)
    assert [p["nome"] for p in r.json()] == ["Dani Rocha"]
    r = await auth_client.get(
        f"/v1/admin/area/pessoas/entregadores/{world['couriers'][0]}/nota-semanal", headers=h
    )
    semanas = r.json()["semanas"]
    assert len(semanas) == 12 and semanas[-1]["nota"] == 5.0


@pytest.mark.asyncio
async def test_quadro_de_disputas(auth_client: AsyncClient, seed: Seed, world: dict) -> None:
    h = admin_token(seed)
    r = await auth_client.get("/v1/admin/disputes/quadro", headers=h)
    card = r.json()[0]
    assert card["stage"] == "aberta" and card["loja_nome"] == "Lanchonete da Praça"
    d = world["disputa"]
    assert (
        await auth_client.patch(
            f"/v1/admin/disputes/{d}/stage", json={"stage": "ouvindo"}, headers=h
        )
    ).status_code == 200
    r = await auth_client.patch(
        f"/v1/admin/disputes/{d}/stage", json={"stage": "recurso"}, headers=h
    )
    assert r.status_code == 422
    r = await auth_client.patch(
        f"/v1/admin/disputes/{d}/decision", json={"outcome": "improcedente"}, headers=h
    )
    assert r.json()["stage"] == "decidida"
    r = await auth_client.patch(
        f"/v1/admin/disputes/{d}/stage", json={"stage": "recurso"}, headers=h
    )
    assert r.status_code == 200 and r.json()["stage"] == "recurso"
    r = await auth_client.patch(
        f"/v1/admin/disputes/{d}/stage", json={"stage": "ouvindo"}, headers=admin_token(seed, "b")
    )
    assert r.status_code == 404


@pytest_asyncio.fixture
async def plataforma(session_factory, seed: Seed) -> dict:
    async with session_factory() as s:
        admin = await s.get(PlatformAdmin, seed.platform_admin.id)
        admin.totp_enrolled = True
        await s.commit()
    return bearer(encode_access(seed.platform_admin.id, "platform_admin", None, "admin_plataforma"))


@pytest.mark.asyncio
async def test_rede_e_abrir_area(
    auth_client: AsyncClient, seed: Seed, world: dict, plataforma: dict
) -> None:
    r = await auth_client.post(
        "/v1/areas",
        json={"codename": "itaperuna", "name": "Itaperuna", "launch_status": "preparing"},
        headers=plataforma,
    )
    assert r.status_code == 201, r.text
    nova = r.json()["id"]
    r = await auth_client.get("/v1/platform/rede", headers=plataforma)
    assert r.status_code == 200
    por_id = {a["area_id"]: a for a in r.json()}
    assert por_id[nova]["launch_status"] == "preparing"
    assert por_id[nova]["passo_atual"] == 1
    padua = por_id[world["area_id"]]
    assert padua["entregadores"] == 3 and "1 zona sem cobertura" in padua["saude"]
    r = await auth_client.post(f"/v1/platform/areas/{nova}/abrir", headers=plataforma)
    assert r.status_code == 409
