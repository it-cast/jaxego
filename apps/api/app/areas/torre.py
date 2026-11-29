"""Torre de controle e ferramentas de zona do admin da área (layout v4, frente C).

Tudo aqui é leitura agregada ou edição da própria área (area_id sempre no WHERE,
TH-09). Nada move dinheiro. As consultas são poucas e fixas por chamada (sem N+1):
cada bloco da torre é uma query agrupada, e o resto é montado em Python.

Horários "do dia" e "por hora" são no fuso de Brasília (UTC-3, sem horário de verão
desde 2019), porque é o turno que o admin enxerga.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import UTC, date, datetime, timedelta, timezone
from statistics import median
from typing import Any

from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.areas.models import Zona
from app.core.exceptions import AppError, NotFoundError

BRT = timezone(timedelta(hours=-3))

# Entrega parada em CRIADA, sem entregador, há mais que isto entra em "precisa de você".
STUCK_AFTER = timedelta(minutes=3)
# Prazo de uma disputa de pagamento direto até a decisão do admin (RN-026).
DISPUTE_SLA = timedelta(days=7)
# Disputa ou recurso que vence em até isto aparece na torre.
DUE_SOON = timedelta(days=2)
# Cadastro esperando revisão da equipe há mais que isto aparece na torre.
KYC_WAIT = timedelta(hours=24)
# Replay: retenção do courier_locations (migration 0050) e passo entre quadros.
REPLAY_DAYS = 7
REPLAY_STEP = timedelta(minutes=1)
# Posição considerada "ao vivo" se mais nova que isto.
LIVE_WINDOW = timedelta(minutes=10)


class ZonaGeometryError(AppError):
    status_code = 422
    code = "zona_geometria"

    def __init__(self, msg: str) -> None:
        super().__init__(msg)


def _now() -> datetime:
    return datetime.now(UTC)


def _aware(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def _iso(dt: datetime | None) -> str | None:
    dt = _aware(dt)
    return dt.isoformat() if dt else None


def local_day_bounds(day: date) -> tuple[datetime, datetime]:
    """[início, fim) do dia `day` em Brasília, em UTC."""
    start = datetime(day.year, day.month, day.day, tzinfo=BRT).astimezone(UTC)
    return start, start + timedelta(days=1)


def first_name(full: str | None) -> str:
    return (full or "").strip().split(" ")[0] or "Entregador"


# ---------------------------------------------------------------------------
# Cobertura das zonas
# ---------------------------------------------------------------------------
async def zona_coverage(session: AsyncSession, area_id: int) -> dict[int, dict[str, int]]:
    """{zona_id: {total, online}}: entregadores ativos que atendem a zona."""
    from app.couriers.models import Courier, CourierZona

    rows = (
        await session.execute(
            select(
                CourierZona.zona_id,
                func.count(CourierZona.courier_id),
                func.sum(func.cast(Courier.is_online, _int_type())),
            )
            .join(Courier, Courier.id == CourierZona.courier_id)
            .where(
                CourierZona.area_id == area_id,
                CourierZona.ativo.is_(True),
                Courier.status == "active",
                Courier.deleted_at.is_(None),
            )
            .group_by(CourierZona.zona_id)
        )
    ).all()
    return {int(z): {"total": int(t or 0), "online": int(o or 0)} for z, t, o in rows}


def _int_type():
    from sqlalchemy import Integer

    return Integer


async def _active_zonas(session: AsyncSession, area_id: int) -> list[Zona]:
    return list(
        (
            await session.execute(
                select(Zona)
                .where(Zona.area_id == area_id, Zona.archived_at.is_(None))
                .order_by(Zona.id)
            )
        )
        .scalars()
        .all()
    )


# ---------------------------------------------------------------------------
# Torre de controle
# ---------------------------------------------------------------------------
async def torre(session: AsyncSession, area_id: int, *, now: datetime | None = None) -> dict:
    """Retrato da área agora: números do turno, mapa, fila "precisa de você" e a faixa
    de pedidos por entregador online, hora a hora (hoje)."""
    from app.couriers.models import Courier, CourierDocument
    from app.deliveries.models import Delivery
    from app.merchants.models import Merchant
    from app.neighborhoods.models import Neighborhood
    from app.payments_direct.models import PaymentDispute
    from app.suspensions.models import SuspensionAppeal

    now = now or _now()
    day_start, day_end = local_day_bounds(now.astimezone(BRT).date())

    # Entregadores (ativos) com posição e se estão em corrida.
    busy_ids = set(
        (
            await session.execute(
                select(Delivery.courier_id).where(
                    Delivery.area_id == area_id,
                    Delivery.courier_id.is_not(None),
                    Delivery.state.in_(("ACEITA", "COLETADA")),
                )
            )
        )
        .scalars()
        .all()
    )
    couriers = (
        await session.execute(
            select(
                Courier.id,
                Courier.full_name,
                Courier.is_online,
                Courier.lat,
                Courier.lng,
                Courier.location_at,
                Courier.vehicle_type,
            ).where(
                Courier.area_id == area_id,
                Courier.status == "active",
                Courier.deleted_at.is_(None),
                Courier.is_online.is_(True),
            )
        )
    ).all()
    map_couriers = []
    for cid, name, _online, lat, lng, loc_at, vehicle in couriers:
        loc_at = _aware(loc_at)
        fresh = loc_at is not None and now - loc_at <= LIVE_WINDOW
        map_couriers.append(
            {
                "id": cid,
                "nome": first_name(name),
                "veiculo": vehicle,
                "em_corrida": cid in busy_ids,
                "lat": float(lat) if lat is not None and fresh else None,
                "lng": float(lng) if lng is not None and fresh else None,
                "posicao_em": _iso(loc_at),
            }
        )

    # Destinos das entregas em andamento (pino verde).
    andamento = (
        await session.execute(
            select(Delivery.id, Delivery.dropoff_lat, Delivery.dropoff_lng, Delivery.state).where(
                Delivery.area_id == area_id,
                Delivery.state.in_(("CRIADA", "ACEITA", "COLETADA")),
                Delivery.dropoff_lat.is_not(None),
            )
        )
    ).all()
    destinos = [
        {"delivery_id": d, "lat": float(la), "lng": float(ln), "state": st}
        for d, la, ln, st in andamento
    ]

    # Entregas de hoje: total, mediana até o aceite e pedidos por hora.
    hoje = (
        await session.execute(
            select(Delivery.created_at, Delivery.accepted_at).where(
                Delivery.area_id == area_id,
                Delivery.created_at >= day_start,
                Delivery.created_at < day_end,
            )
        )
    ).all()
    waits = [
        (_aware(a) - _aware(c)).total_seconds()  # type: ignore[operator]
        for c, a in hoje
        if a is not None and c is not None and _aware(a) >= _aware(c)  # type: ignore[operator]
    ]
    pedidos_por_hora: dict[int, int] = defaultdict(int)
    for c, _a in hoje:
        pedidos_por_hora[_aware(c).astimezone(BRT).hour] += 1  # type: ignore[union-attr]

    online_por_hora = await _online_per_hour(session, area_id, day_start, day_end)
    faixa = []
    for h in range(24):
        p = pedidos_por_hora.get(h, 0)
        o = online_por_hora.get(h, 0)
        faixa.append(
            {
                "hora": h,
                "pedidos": p,
                "online": o,
                # pedidos por entregador; sem ninguém online e com pedido = falta total
                "razao": round(p / o, 2) if o else (float(p) if p else 0.0),
            }
        )

    # --- Precisa de você -----------------------------------------------------
    precisa: list[dict[str, Any]] = []

    paradas = (
        await session.execute(
            select(
                Delivery.id,
                Delivery.created_at,
                Merchant.trade_name,
                Neighborhood.name,
            )
            .join(Merchant, Merchant.id == Delivery.merchant_id)
            .outerjoin(Neighborhood, Neighborhood.id == Delivery.dropoff_neighborhood_id)
            .where(
                Delivery.area_id == area_id,
                Delivery.state == "CRIADA",
                Delivery.courier_id.is_(None),
                Delivery.created_at <= now - STUCK_AFTER,
            )
            .order_by(Delivery.created_at)
            .limit(20)
        )
    ).all()
    for did, created, loja, bairro in paradas:
        minutos = int((now - _aware(created)).total_seconds() // 60)  # type: ignore[operator]
        precisa.append(
            {
                "tipo": "entrega_parada",
                "severidade": "alta",
                "delivery_id": did,
                "titulo": f"#{did} sem entregador há {minutos} min",
                "detalhe": f"{loja} para {bairro or 'o destino'}.",
                "minutos": minutos,
            }
        )

    kyc_rows = (
        await session.execute(
            select(func.count(func.distinct(CourierDocument.courier_id)))
            .join(Courier, Courier.id == CourierDocument.courier_id)
            .where(
                CourierDocument.area_id == area_id,
                CourierDocument.status == "pending",
                CourierDocument.submitted_at <= now - KYC_WAIT,
                Courier.status == "pending_kyc",
            )
        )
    ).scalar() or 0
    if kyc_rows:
        precisa.append(
            {
                "tipo": "cadastros",
                "severidade": "media",
                "titulo": (
                    f"{kyc_rows} cadastro{'s' if kyc_rows > 1 else ''} esperando há mais de 24 h"
                ),
                "detalhe": "A revisão é da equipe de cada entregador. Cobre as equipes.",
                "quantidade": int(kyc_rows),
            }
        )

    disputas = (
        await session.execute(
            select(PaymentDispute.id, PaymentDispute.opened_at, PaymentDispute.reason).where(
                PaymentDispute.area_id == area_id,
                PaymentDispute.status == "open",
            )
        )
    ).all()
    for pid, opened, reason in disputas:
        due = _aware(opened) + DISPUTE_SLA  # type: ignore[operator]
        if due - now <= DUE_SOON:
            dias = max(0, (due - now).days)
            precisa.append(
                {
                    "tipo": "disputa",
                    "severidade": "media",
                    "dispute_id": pid,
                    "titulo": (
                        f"Disputa #{pid} vence "
                        + ("hoje" if dias == 0 else f"em {dias} dia" + ("s" if dias > 1 else ""))
                    ),
                    "detalhe": reason or "Pagamento direto contestado pela loja.",
                    "vence_em": _iso(due),
                }
            )

    recursos = (
        await session.execute(
            select(SuspensionAppeal.id, SuspensionAppeal.sla_due_at).where(
                SuspensionAppeal.area_id == area_id,
                SuspensionAppeal.decision.is_(None),
                SuspensionAppeal.sla_due_at <= now + DUE_SOON,
            )
        )
    ).all()
    for aid, due in recursos:
        precisa.append(
            {
                "tipo": "recurso",
                "severidade": "media",
                "appeal_id": aid,
                "titulo": f"Recurso de suspensão #{aid} no prazo",
                "detalhe": "O prazo de resposta está acabando.",
                "vence_em": _iso(due),
            }
        )

    zonas = await _active_zonas(session, area_id)
    cobertura = await zona_coverage(session, area_id)
    zonas_out = []
    for z in zonas:
        cov = cobertura.get(z.id, {"total": 0, "online": 0})
        zonas_out.append(
            {
                "id": z.id,
                "nome": z.name,
                "boundary": z.boundary,
                "entregadores": cov["total"],
                "online": cov["online"],
            }
        )
        if cov["total"] == 0:
            precisa.append(
                {
                    "tipo": "zona_sem_cobertura",
                    "severidade": "baixa",
                    "zona_id": z.id,
                    "titulo": f"Zona {z.name} com 0 entregadores",
                    "detalhe": "Nenhum entregador ativo atende esta zona.",
                }
            )

    ordem = {"alta": 0, "media": 1, "baixa": 2}
    precisa.sort(key=lambda p: ordem[p["severidade"]])

    return {
        "agora": _iso(now),
        "numeros": {
            "online": len(map_couriers),
            "em_corrida": sum(1 for c in map_couriers if c["em_corrida"]),
            "entregas_hoje": len(hoje),
            "mediana_aceite_s": int(median(waits)) if waits else None,
        },
        "entregadores": map_couriers,
        "destinos": destinos,
        "zonas": zonas_out,
        "precisa": precisa,
        "faixa": faixa,
    }


async def _online_per_hour(
    session: AsyncSession, area_id: int, start: datetime, end: datetime
) -> dict[int, int]:
    """Entregadores distintos que mandaram posição em cada hora (Brasília) do dia."""
    from app.tracking.models import CourierLocation

    hour_utc = func.extract("hour", CourierLocation.recorded_at)
    rows = (
        await session.execute(
            select(hour_utc, func.count(func.distinct(CourierLocation.courier_id)))
            .where(
                CourierLocation.area_id == area_id,
                CourierLocation.recorded_at >= start,
                CourierLocation.recorded_at < end,
            )
            .group_by(hour_utc)
        )
    ).all()
    out: dict[int, int] = {}
    for h, n in rows:
        local = (int(h) - 3) % 24
        out[local] = out.get(local, 0) + int(n)
    return out


# ---------------------------------------------------------------------------
# Replay do turno
# ---------------------------------------------------------------------------
async def replay(
    session: AsyncSession,
    area_id: int,
    *,
    day: date,
    hora_de: int = 0,
    hora_ate: int = 24,
    now: datetime | None = None,
) -> dict:
    """Quadros de 1 em 1 minuto com a última posição de cada entregador naquele minuto.

    Fonte: courier_locations (7 dias de retenção). Fora da janela → 422 (não há dado).
    """
    from app.couriers.models import Courier
    from app.tracking.models import CourierLocation

    now = now or _now()
    if day > now.astimezone(BRT).date() or (now.astimezone(BRT).date() - day).days >= REPLAY_DAYS:
        raise ZonaGeometryError(f"O replay cobre só os últimos {REPLAY_DAYS} dias.")
    hora_de = max(0, min(23, hora_de))
    hora_ate = max(hora_de + 1, min(24, hora_ate))
    d0, _ = local_day_bounds(day)
    start = d0 + timedelta(hours=hora_de)
    end = d0 + timedelta(hours=hora_ate)

    rows = (
        await session.execute(
            select(
                CourierLocation.courier_id,
                CourierLocation.lat,
                CourierLocation.lng,
                CourierLocation.delivery_id,
                CourierLocation.recorded_at,
            )
            .where(
                CourierLocation.area_id == area_id,
                CourierLocation.recorded_at >= start,
                CourierLocation.recorded_at < end,
            )
            .order_by(CourierLocation.recorded_at)
            .limit(200_000)
        )
    ).all()
    ids = {r[0] for r in rows}
    nomes: dict[int, str] = {}
    if ids:
        nomes = {
            cid: first_name(n)
            for cid, n in (
                await session.execute(
                    select(Courier.id, Courier.full_name).where(
                        Courier.area_id == area_id, Courier.id.in_(ids)
                    )
                )
            ).all()
        }

    # Agrupa por minuto, ficando com a última posição de cada entregador no minuto.
    quadros: dict[datetime, dict[int, dict]] = defaultdict(dict)
    for cid, lat, lng, did, at in rows:
        at = _aware(at)
        minuto = at.replace(second=0, microsecond=0)  # type: ignore[union-attr]
        quadros[minuto][cid] = {
            "id": cid,
            "lat": round(float(lat), 6),
            "lng": round(float(lng), 6),
            "em_corrida": did is not None,
        }
    frames = [
        {"t": _iso(t), "entregadores": list(pos.values())} for t, pos in sorted(quadros.items())
    ]
    return {
        "dia": day.isoformat(),
        "de": _iso(start),
        "ate": _iso(end),
        "passo_s": int(REPLAY_STEP.total_seconds()),
        "nomes": {str(k): v for k, v in nomes.items()},
        "quadros": frames,
    }


# ---------------------------------------------------------------------------
# Zonas: preços, simulação, juntar e dividir
# ---------------------------------------------------------------------------
async def _zona(session: AsyncSession, area_id: int, zona_id: int) -> Zona:
    zona = await session.get(Zona, zona_id)
    if zona is None or zona.area_id != area_id:
        raise NotFoundError("Zona não encontrada.")
    return zona


async def zona_precos(session: AsyncSession, area_id: int, zona_id: int) -> dict:
    """Menor, mediana e maior preço que os entregadores definiram para a zona."""
    from app.couriers.models import Courier, CourierZona

    zona = await _zona(session, area_id, zona_id)
    precos = sorted(
        int(p)
        for p in (
            await session.execute(
                select(CourierZona.preco_cents)
                .join(Courier, Courier.id == CourierZona.courier_id)
                .where(
                    CourierZona.area_id == area_id,
                    CourierZona.zona_id == zona.id,
                    CourierZona.ativo.is_(True),
                    CourierZona.preco_cents > 0,
                    Courier.status == "active",
                    Courier.deleted_at.is_(None),
                )
            )
        )
        .scalars()
        .all()
    )
    return {
        "zona_id": zona.id,
        "piso_cents": zona.piso_cents,
        "entregadores": len(precos),
        "menor_cents": precos[0] if precos else None,
        "mediana_cents": int(median(precos)) if precos else None,
        "maior_cents": precos[-1] if precos else None,
    }


async def zona_simular(
    session: AsyncSession, area_id: int, zona_id: int, *, piso_cents: int
) -> dict:
    """O que muda se o piso da zona for `piso_cents`.

    - `sobem`: quem já atende a zona abaixo do novo piso (o preço deles sobe até o piso).
    - `atraidos`: entregadores ativos que NÃO atendem a zona e cobram, na mediana das
      zonas que atendem, menos que o novo piso: passam a ganhar mais lá por corrida.
    Nenhuma alteração é gravada.
    """
    from app.couriers.models import Courier, CourierZona

    zona = await _zona(session, area_id, zona_id)
    rows = (
        await session.execute(
            select(
                CourierZona.courier_id,
                CourierZona.zona_id,
                CourierZona.ativo,
                CourierZona.preco_cents,
                Courier.full_name,
            )
            .join(Courier, Courier.id == CourierZona.courier_id)
            .where(
                CourierZona.area_id == area_id,
                Courier.status == "active",
                Courier.deleted_at.is_(None),
            )
        )
    ).all()
    nome: dict[int, str] = {}
    na_zona: dict[int, int] = {}
    outras: dict[int, list[int]] = defaultdict(list)
    for cid, zid, ativo, preco, full in rows:
        nome[cid] = full
        if not ativo:
            continue
        if zid == zona.id:
            na_zona[cid] = int(preco or 0)
        elif preco:
            outras[cid].append(int(preco))

    sobem = [
        {"id": cid, "nome": nome[cid], "preco_cents": p}
        for cid, p in na_zona.items()
        if 0 < p < piso_cents
    ]
    atraidos = []
    for cid, precos in outras.items():
        if cid in na_zona or not precos:
            continue
        med = int(median(precos))
        if med < piso_cents:
            atraidos.append({"id": cid, "nome": nome[cid], "mediana_cents": med})
    atraidos.sort(key=lambda a: a["mediana_cents"])
    return {
        "zona_id": zona.id,
        "zona": zona.name,
        "piso_atual_cents": zona.piso_cents,
        "piso_simulado_cents": piso_cents,
        "atendem_hoje": len(na_zona),
        "sobem": sobem,
        "atraidos": atraidos,
    }


def _shape(boundary: dict | None):
    from shapely.geometry import shape

    if not boundary:
        raise ZonaGeometryError("A zona não tem polígono desenhado.")
    try:
        geom = shape(boundary)
    except Exception as exc:  # noqa: BLE001
        raise ZonaGeometryError("Polígono inválido.") from exc
    if not geom.is_valid:
        geom = geom.buffer(0)
    return geom


def _to_polygon_geojson(geom) -> dict:
    from shapely.geometry import mapping

    if geom.geom_type == "MultiPolygon":
        # Junta encostadas viram MultiPolygon quando há fresta: fecha a fresta mínima.
        geom = geom.buffer(1e-6).buffer(-1e-6)
        if geom.geom_type == "MultiPolygon":
            raise ZonaGeometryError("As zonas não se encostam: desenhe uma ponte entre elas.")
    if geom.geom_type != "Polygon":
        raise ZonaGeometryError("O resultado não é um polígono.")
    m = mapping(geom)
    return {
        "type": "Polygon",
        "coordinates": [[list(p) for p in ring] for ring in m["coordinates"]],
    }


async def _move_zona_refs(session: AsyncSession, area_id: int, *, de: int, para: int) -> None:
    """Passa entregadores, equipes e entregas da zona `de` para `para` (merge)."""
    from app.couriers.models import CourierZona
    from app.deliveries.models import Delivery
    from app.teams.models import TeamZona

    alvo_cz = {
        cz.courier_id: cz
        for cz in (
            await session.execute(
                select(CourierZona).where(
                    CourierZona.area_id == area_id, CourierZona.zona_id == para
                )
            )
        ).scalars()
    }
    for cz in (
        (
            await session.execute(
                select(CourierZona).where(CourierZona.area_id == area_id, CourierZona.zona_id == de)
            )
        )
        .scalars()
        .all()
    ):
        alvo = alvo_cz.get(cz.courier_id)
        if alvo is None:
            cz.zona_id = para
        else:
            # Atende se atendia qualquer uma; fica o maior preço (não baixa ganho de ninguém).
            alvo.ativo = alvo.ativo or cz.ativo
            alvo.preco_cents = max(alvo.preco_cents or 0, cz.preco_cents or 0)
            await session.delete(cz)

    alvo_tz = {
        tz.team_id: tz
        for tz in (
            await session.execute(
                select(TeamZona).where(TeamZona.area_id == area_id, TeamZona.zona_id == para)
            )
        ).scalars()
    }
    for tz in (
        (
            await session.execute(
                select(TeamZona).where(TeamZona.area_id == area_id, TeamZona.zona_id == de)
            )
        )
        .scalars()
        .all()
    ):
        alvo = alvo_tz.get(tz.team_id)
        if alvo is None:
            tz.zona_id = para
        else:
            alvo.preco_minimo_cents = max(alvo.preco_minimo_cents or 0, tz.preco_minimo_cents or 0)
            await session.delete(tz)

    for d in (
        (
            await session.execute(
                select(Delivery).where(and_(Delivery.area_id == area_id, Delivery.zona_id == de))
            )
        )
        .scalars()
        .all()
    ):
        d.zona_id = para
    await session.flush()


async def zona_juntar(
    session: AsyncSession, area_id: int, *, zona_a: int, zona_b: int, nome: str | None
) -> Zona:
    """Junta B em A: polígono vira a união, referências de B passam para A, B some."""
    if zona_a == zona_b:
        raise ZonaGeometryError("Escolha duas zonas diferentes.")
    a = await _zona(session, area_id, zona_a)
    b = await _zona(session, area_id, zona_b)
    uniao = _shape(a.boundary).union(_shape(b.boundary))
    a.boundary = _to_polygon_geojson(uniao)
    if nome:
        a.name = nome
    if b.piso_cents and (a.piso_cents or 0) < b.piso_cents:
        a.piso_cents = b.piso_cents
    await _move_zona_refs(session, area_id, de=b.id, para=a.id)
    await session.delete(b)
    await session.flush()
    return a


async def zona_dividir(
    session: AsyncSession,
    area_id: int,
    zona_id: int,
    *,
    linha: dict,
    nomes: tuple[str, str],
) -> tuple[Zona, Zona]:
    """Corta a zona por uma linha. A original fica com a maior parte; a nova herda
    piso, equipes e entregadores (mesma cobertura e preço)."""
    from shapely.geometry import shape
    from shapely.ops import split

    from app.couriers.models import CourierZona
    from app.teams.models import TeamZona

    zona = await _zona(session, area_id, zona_id)
    poly = _shape(zona.boundary)
    try:
        cutter = shape(linha)
    except Exception as exc:  # noqa: BLE001
        raise ZonaGeometryError("Linha de corte inválida.") from exc
    if cutter.geom_type != "LineString":
        raise ZonaGeometryError("Desenhe uma linha para dividir.")
    partes = [g for g in split(poly, cutter).geoms if g.geom_type == "Polygon" and g.area > 0]
    if len(partes) != 2:
        raise ZonaGeometryError("A linha precisa atravessar a zona de um lado ao outro, uma vez.")
    partes.sort(key=lambda g: g.area, reverse=True)

    zona.boundary = _to_polygon_geojson(partes[0])
    zona.name = nomes[0] or zona.name
    nova = Zona(
        area_id=area_id,
        name=nomes[1] or f"{zona.name} 2",
        boundary=_to_polygon_geojson(partes[1]),
        piso_cents=zona.piso_cents,
    )
    session.add(nova)
    await session.flush()

    for cz in (
        (
            await session.execute(
                select(CourierZona).where(
                    CourierZona.area_id == area_id, CourierZona.zona_id == zona.id
                )
            )
        )
        .scalars()
        .all()
    ):
        session.add(
            CourierZona(
                area_id=area_id,
                courier_id=cz.courier_id,
                zona_id=nova.id,
                ativo=cz.ativo,
                preco_cents=cz.preco_cents,
            )
        )
    for tz in (
        (
            await session.execute(
                select(TeamZona).where(TeamZona.area_id == area_id, TeamZona.zona_id == zona.id)
            )
        )
        .scalars()
        .all()
    ):
        session.add(
            TeamZona(
                area_id=area_id,
                team_id=tz.team_id,
                zona_id=nova.id,
                preco_minimo_cents=tz.preco_minimo_cents,
            )
        )
    await session.flush()
    return zona, nova


# ---------------------------------------------------------------------------
# Pessoas: entregadores da área e nota por semana
# ---------------------------------------------------------------------------
async def pessoas_entregadores(
    session: AsyncSession, area_id: int, *, busca: str | None = None, now: datetime | None = None
) -> list[dict]:
    """Entregadores da área com situação, nota (90 dias), corridas em 30 dias, tempo
    mediano até aceitar e as zonas que atendem. Quatro queries, sem N+1."""
    from app.areas.models import Zona as ZonaM
    from app.couriers.models import Courier, CourierZona
    from app.deliveries.models import Delivery
    from app.ratings.models import CourierRating

    now = now or _now()
    stmt = select(Courier).where(Courier.area_id == area_id, Courier.deleted_at.is_(None))
    if busca:
        like = f"%{busca.strip()}%"
        digits = "".join(ch for ch in busca if ch.isdigit())
        conds = [Courier.full_name.ilike(like), Courier.vehicle_plate.ilike(like)]
        if len(digits) >= 3:
            conds.append(Courier.cpf.like(f"%{digits}%"))
        from sqlalchemy import or_

        stmt = stmt.where(or_(*conds))
    couriers = list((await session.execute(stmt.order_by(Courier.full_name).limit(300))).scalars())
    ids = [c.id for c in couriers]
    if not ids:
        return []

    notas = {
        cid: (float(avg), int(n))
        for cid, avg, n in (
            await session.execute(
                select(CourierRating.courier_id, func.avg(CourierRating.stars), func.count())
                .where(
                    CourierRating.courier_id.in_(ids),
                    CourierRating.created_at >= now - timedelta(days=90),
                )
                .group_by(CourierRating.courier_id)
            )
        ).all()
    }
    corridas: dict[int, list[float]] = defaultdict(list)
    contagem: dict[int, int] = defaultdict(int)
    for cid, created, accepted, state in (
        await session.execute(
            select(
                Delivery.courier_id, Delivery.created_at, Delivery.accepted_at, Delivery.state
            ).where(
                Delivery.area_id == area_id,
                Delivery.courier_id.in_(ids),
                Delivery.created_at >= now - timedelta(days=30),
            )
        )
    ).all():
        if state in ("ENTREGUE", "FINALIZADA"):
            contagem[cid] += 1
        if accepted and created:
            corridas[cid].append((_aware(accepted) - _aware(created)).total_seconds())  # type: ignore[operator]
    em_corrida = set(
        (
            await session.execute(
                select(Delivery.courier_id).where(
                    Delivery.area_id == area_id,
                    Delivery.courier_id.in_(ids),
                    Delivery.state.in_(("ACEITA", "COLETADA")),
                )
            )
        ).scalars()
    )
    zonas: dict[int, list[str]] = defaultdict(list)
    for cid, nome in (
        await session.execute(
            select(CourierZona.courier_id, ZonaM.name)
            .join(ZonaM, ZonaM.id == CourierZona.zona_id)
            .where(
                CourierZona.courier_id.in_(ids),
                CourierZona.ativo.is_(True),
                ZonaM.archived_at.is_(None),
            )
            .order_by(ZonaM.name)
        )
    ).all():
        zonas[cid].append(nome)

    out = []
    for c in couriers:
        if c.status == "active":
            situacao = (
                "online, em corrida"
                if c.id in em_corrida
                else ("online" if c.is_online else "offline")
            )
        else:
            situacao = {
                "pending_kyc": "cadastro em análise",
                "suspended": "suspenso",
                "banned": "banido",
            }.get(c.status, c.status)
        nota = notas.get(c.id)
        out.append(
            {
                "id": c.id,
                "nome": c.full_name,
                "veiculo": c.vehicle_type,
                "placa": c.vehicle_plate,
                "status": c.status,
                "situacao": situacao,
                "online": bool(c.is_online),
                "nota": round(nota[0], 1) if nota else None,
                "avaliacoes": nota[1] if nota else 0,
                "corridas_30d": contagem.get(c.id, 0),
                "aceite_mediana_s": int(median(corridas[c.id])) if corridas.get(c.id) else None,
                "zonas": zonas.get(c.id, []),
            }
        )
    return out


async def nota_semanal(
    session: AsyncSession,
    area_id: int,
    courier_id: int,
    *,
    semanas: int = 12,
    now: datetime | None = None,
) -> dict:
    """Média de estrelas por semana (segunda a domingo, Brasília), últimas `semanas`."""
    from app.couriers.models import Courier
    from app.ratings.models import CourierRating

    now = now or _now()
    courier = await session.get(Courier, courier_id)
    if courier is None or courier.area_id != area_id:
        raise NotFoundError("Entregador não encontrado.")
    hoje = now.astimezone(BRT).date()
    seg = hoje - timedelta(days=hoje.weekday())
    inicio_sem = [seg - timedelta(weeks=i) for i in range(semanas - 1, -1, -1)]
    start, _ = local_day_bounds(inicio_sem[0])
    rows = (
        await session.execute(
            select(CourierRating.stars, CourierRating.created_at).where(
                CourierRating.courier_id == courier_id, CourierRating.created_at >= start
            )
        )
    ).all()
    por_sem: dict[date, list[int]] = defaultdict(list)
    for stars, at in rows:
        d = _aware(at).astimezone(BRT).date()  # type: ignore[union-attr]
        por_sem[d - timedelta(days=d.weekday())].append(int(stars))
    return {
        "courier_id": courier_id,
        "semanas": [
            {
                "inicio": s.isoformat(),
                "nota": round(sum(por_sem[s]) / len(por_sem[s]), 2) if por_sem.get(s) else None,
                "avaliacoes": len(por_sem.get(s, [])),
            }
            for s in inicio_sem
        ],
    }
