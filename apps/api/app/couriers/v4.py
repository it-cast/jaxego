"""Endpoints do app do entregador, layout v4 (wireframes E-*.html, DEC da frente B).

Todos self-only (o ator courier só lê e escreve a própria linha — `_own_courier`, 404
sem vazar existência) e area-scoped. Dinheiro em centavos inteiros.

- POST /couriers/{id}/pause                 Pausar N min (tela Rua, oferta sem resposta)
- GET  /couriers/{id}/today                 corridas e ganho de hoje, online há quanto, por hora
- GET  /couriers/{id}/demand                onde tem pedido agora (zonas com pedidos na última hora)
- GET  /couriers/{id}/runs?period=          corridas com loja, bairro e hora (aba Corridas)
- GET  /couriers/{id}/earnings/week         ganhos por dia da semana + melhor horário
- GET  /couriers/{id}/pricing/simulate      posição na ordem de preço da zona
- GET/POST /couriers/{id}/deliveries/{d}/pickup-rating   como foi a coleta na loja
- POST /couriers/{id}/help                  Ajuda durante a corrida (registra e devolve o contato)
"""

from __future__ import annotations

import math
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Request, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import AreaScopeDep, CurrentUser
from app.auth.principals import Actor
from app.core.exceptions import AppError, NotFoundError
from app.couriers.models import Courier, CourierZona
from app.db.session import get_session

# Sem prefixo: incluído dentro do router de /couriers (couriers/router.py, no fim).
router = APIRouter(tags=["couriers-v4"])
SessionDep = Annotated[AsyncSession, Depends(get_session)]

TZ = ZoneInfo("America/Sao_Paulo")
DELIVERED_STATES = ("ENTREGUE", "FINALIZADA")
RETURN_STATE = "RECUSADA_NO_DESTINO"  # cliente ausente: retorno à loja, frete + taxa de retorno
WEEKDAYS = ("seg", "ter", "qua", "qui", "sex", "sáb", "dom")
WEEKDAYS_LONG = ("segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo")


class ConflictError(AppError):
    status_code = 409
    code = "conflict"


async def _own(session: AsyncSession, courier_id: int, user: Actor, scope: int | None) -> Courier:
    if user.type != "courier" or user.id != courier_id:
        raise NotFoundError("Entregador não encontrado.")
    stmt = select(Courier).where(Courier.id == courier_id)
    if scope is not None:
        stmt = stmt.where(Courier.area_id == scope)
    courier = (await session.execute(stmt)).scalar_one_or_none()
    if courier is None or courier.deleted_at is not None:
        raise NotFoundError("Entregador não encontrado.")
    return courier


def _utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def _local_midnight(now: datetime) -> datetime:
    local = now.astimezone(TZ)
    return local.replace(hour=0, minute=0, second=0, microsecond=0)


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6_371_000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def polygon_centroid(boundary: dict | None) -> tuple[float, float] | None:
    """Centro aproximado (média dos vértices) de um Polygon GeoJSON → (lat, lng)."""
    try:
        ring = boundary["coordinates"][0]  # type: ignore[index]
        pts = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
        lng = sum(p[0] for p in pts) / len(pts)
        lat = sum(p[1] for p in pts) / len(pts)
        return lat, lng
    except (KeyError, IndexError, TypeError, ZeroDivisionError):
        return None


# ---------------------------------------------------------------------------
# Pausa
# ---------------------------------------------------------------------------
class PauseBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    minutes: int = Field(default=15, ge=5, le=60)


@router.post("/{courier_id}/pause")
async def pause(
    courier_id: int, body: PauseBody, user: CurrentUser, scope: AreaScopeDep, session: SessionDep
) -> dict:
    """Fica offline por `minutes` (sem ofertas). O app volta online quando a pausa acaba."""
    courier = await _own(session, courier_id, user, scope)
    if courier.status != "active":
        raise ConflictError("Termine sua validação para ficar online.")
    now = datetime.now(UTC)
    courier.paused_until = now + timedelta(minutes=body.minutes)
    courier.is_online = False
    await session.commit()
    return {
        "is_online": False,
        "paused_until": courier.paused_until.isoformat(),
        "online_until": _utc(courier.online_until).isoformat() if courier.online_until else None,
    }


# ---------------------------------------------------------------------------
# Hoje (tela Rua)
# ---------------------------------------------------------------------------
@router.get("/{courier_id}/today")
async def today(
    courier_id: int, user: CurrentUser, scope: AreaScopeDep, session: SessionDep
) -> dict:
    from app.deliveries.models import Delivery

    courier = await _own(session, courier_id, user, scope)
    now = datetime.now(UTC)
    start = _local_midnight(now).astimezone(UTC)
    row = (
        await session.execute(
            select(func.count(Delivery.id), func.coalesce(func.sum(Delivery.price_cents), 0)).where(
                Delivery.courier_id == courier.id,
                Delivery.delivered_at >= start,
                Delivery.state.in_(DELIVERED_STATES),
            )
        )
    ).first()
    count = int(row[0] or 0) if row else 0
    cents = int(row[1] or 0) if row else 0
    since = _utc(courier.online_since) if courier.is_online else None
    online_minutes = int((now - since).total_seconds() // 60) if since else 0
    per_hour = int(cents / (online_minutes / 60)) if online_minutes >= 30 else None
    paused = _utc(courier.paused_until)
    return {
        "deliveries": count,
        "earnings_cents": cents,
        "online_since": since.isoformat() if since else None,
        "online_minutes": online_minutes,
        "per_hour_cents": per_hour,
        "daily_goal_cents": courier.daily_goal_cents,
        "paused_until": paused.isoformat() if paused and paused > now else None,
    }


# ---------------------------------------------------------------------------
# Onde tem pedido agora
# ---------------------------------------------------------------------------
@router.get("/{courier_id}/demand")
async def demand(
    courier_id: int, user: CurrentUser, scope: AreaScopeDep, session: SessionDep
) -> dict:
    """Pedidos criados na última hora por zona e entregadores online que atendem cada uma.

    Só contagens (nenhum endereço, nenhum cliente): o entregador vê onde a cidade está
    pedindo, não quem pediu.
    """
    from app.areas.models import Zona
    from app.deliveries.models import Delivery

    courier = await _own(session, courier_id, user, scope)
    since = datetime.now(UTC) - timedelta(hours=1)
    zonas = list(
        (await session.execute(select(Zona).where(Zona.area_id == courier.area_id))).scalars().all()
    )
    orders = dict(
        (
            await session.execute(
                select(Delivery.zona_id, func.count(Delivery.id))
                .where(
                    Delivery.area_id == courier.area_id,
                    Delivery.created_at >= since,
                    Delivery.zona_id.is_not(None),
                )
                .group_by(Delivery.zona_id)
            )
        ).all()
    )
    online = dict(
        (
            await session.execute(
                select(CourierZona.zona_id, func.count(CourierZona.id))
                .join(Courier, Courier.id == CourierZona.courier_id)
                .where(
                    Courier.area_id == courier.area_id,
                    Courier.is_online.is_(True),
                    CourierZona.ativo.is_(True),
                )
                .group_by(CourierZona.zona_id)
            )
        ).all()
    )
    me = (
        (float(courier.lat), float(courier.lng))
        if courier.lat is not None and courier.lng is not None
        else None
    )
    items = []
    for z in zonas:
        c = polygon_centroid(z.boundary)
        n = int(orders.get(z.id, 0))
        items.append(
            {
                "zona_id": z.id,
                "zona_nome": z.name,
                "orders_last_hour": n,
                "couriers_online": int(online.get(z.id, 0)),
                "lat": c[0] if c else None,
                "lng": c[1] if c else None,
                "distance_m": int(haversine_m(me[0], me[1], c[0], c[1])) if me and c else None,
            }
        )
    hot = sorted(
        (i for i in items if i["orders_last_hour"] > 0),
        key=lambda i: i["orders_last_hour"] / (i["couriers_online"] + 1),
        reverse=True,
    )
    return {"zones": items, "suggestion": hot[0] if hot else None}


# ---------------------------------------------------------------------------
# Corridas
# ---------------------------------------------------------------------------
@router.get("/{courier_id}/runs")
async def runs(
    courier_id: int,
    user: CurrentUser,
    scope: AreaScopeDep,
    session: SessionDep,
    period: Literal["today", "week", "month"] = "today",
    with_return: bool = False,
    q: str | None = Query(default=None, max_length=60),
    limit: int = Query(default=50, ge=1, le=200),
) -> dict:
    from app.deliveries.models import Delivery
    from app.merchants.models import Merchant
    from app.neighborhoods.models import Neighborhood

    courier = await _own(session, courier_id, user, scope)
    now = datetime.now(UTC)
    midnight = _local_midnight(now)
    if period == "today":
        start = midnight
    elif period == "week":
        start = midnight - timedelta(days=midnight.weekday())
    else:
        start = midnight.replace(day=1)
    start_utc = start.astimezone(UTC)

    stmt = (
        select(Delivery, Merchant.trade_name, Neighborhood.name)
        .join(Merchant, Merchant.id == Delivery.merchant_id)
        .outerjoin(Neighborhood, Neighborhood.id == Delivery.dropoff_neighborhood_id)
        .where(Delivery.courier_id == courier.id, Delivery.created_at >= start_utc)
        .order_by(Delivery.created_at.desc())
        .limit(limit)
    )
    if with_return:
        stmt = stmt.where(Delivery.state == RETURN_STATE)
    if q:
        like = f"%{q.strip()}%"
        digits = "".join(ch for ch in q if ch.isdigit())
        cond = Merchant.trade_name.ilike(like) | Neighborhood.name.ilike(like)
        if digits:
            cond = cond | (Delivery.id == int(digits))
        stmt = stmt.where(cond)
    rows = (await session.execute(stmt)).all()

    items = []
    total_cents = 0
    done = 0
    for d, trade_name, hood in rows:
        counts = d.state in (*DELIVERED_STATES, RETURN_STATE)
        earned = (d.price_cents or 0) if counts else 0
        if counts:
            done += 1
            total_cents += earned
        when = _utc(d.delivered_at or d.cancelled_at or d.created_at)
        items.append(
            {
                "id": d.id,
                "state": d.state,
                "merchant_trade_name": trade_name,
                "neighborhood_name": hood,
                "distance_m": d.distance_m,
                "earned_cents": earned,
                "price_cents": d.price_cents,
                "payment_method": d.payment_method,
                "cancel_actor_type": d.cancel_actor_type,
                "collected": d.collected_at is not None,
                "at": when.isoformat() if when else None,
            }
        )
    return {"period": period, "count": done, "earnings_cents": total_cents, "items": items}


# ---------------------------------------------------------------------------
# Ganhos da semana + melhor horário
# ---------------------------------------------------------------------------
def best_slot(
    points: list[tuple[datetime, int]], *, weeks: int = 4, span_h: int = 3
) -> dict | None:
    """Janela de `span_h` horas (mesmo dia da semana) com mais ganho médio por semana."""
    buckets: dict[tuple[int, int], int] = defaultdict(int)
    for at, cents in points:
        local = at.astimezone(TZ)
        buckets[(local.weekday(), local.hour)] += cents
    best: tuple[int, int, int] | None = None
    for wd in range(7):
        for h in range(0, 24 - span_h + 1):
            total = sum(buckets.get((wd, h + i), 0) for i in range(span_h))
            if total and (best is None or total > best[2]):
                best = (wd, h, total)
    if best is None:
        return None
    wd, h, total = best
    return {
        "weekday": wd,
        "weekday_label": WEEKDAYS_LONG[wd],
        "start_hour": h,
        "end_hour": h + span_h,
        "per_hour_cents": int(total / weeks / span_h),
    }


@router.get("/{courier_id}/earnings/week")
async def earnings_week(
    courier_id: int, user: CurrentUser, scope: AreaScopeDep, session: SessionDep
) -> dict:
    from app.deliveries.models import Delivery

    courier = await _own(session, courier_id, user, scope)
    now = datetime.now(UTC)
    midnight = _local_midnight(now)
    monday = midnight - timedelta(days=midnight.weekday())
    since = min(monday, midnight - timedelta(days=28)).astimezone(UTC)
    rows = (
        await session.execute(
            select(Delivery.delivered_at, Delivery.price_cents).where(
                Delivery.courier_id == courier.id,
                Delivery.delivered_at >= since,
                Delivery.state.in_(DELIVERED_STATES),
            )
        )
    ).all()
    points = [(_utc(at), int(c or 0)) for at, c in rows if at is not None]
    days = [0] * 7
    for at, cents in points:
        local = at.astimezone(TZ)
        if local >= monday:
            days[local.weekday()] += cents
    four_weeks = [
        (at, c) for at, c in points if at >= (midnight - timedelta(days=28)).astimezone(UTC)
    ]
    return {
        "days": [{"label": WEEKDAYS[i], "cents": days[i]} for i in range(7)],
        "total_cents": sum(days),
        "today_index": midnight.weekday(),
        "best_slot": best_slot(four_weeks),
    }


# ---------------------------------------------------------------------------
# Simulador de preço
# ---------------------------------------------------------------------------
def rank_position(my_price: int, others: list[int]) -> int:
    """Posição (1 = mais barato) de `my_price` entre os preços dos outros; empate fica junto."""
    return 1 + sum(1 for p in others if p < my_price)


@router.get("/{courier_id}/pricing/simulate")
async def simulate_price(
    courier_id: int,
    user: CurrentUser,
    scope: AreaScopeDep,
    session: SessionDep,
    zona_id: int,
    preco_cents: int = Query(ge=0, le=100_000),
) -> dict:
    """Onde `preco_cents` deixa o entregador na ordem de preço da zona.

    A ordem de oferta também pesa favoritos e score (cascade.py); isto mostra só o preço.
    """
    from app.areas.models import Zona
    from app.deliveries.models import Delivery
    from app.teams.models import TeamZona
    from app.tracking.models import DeliveryLocation

    courier = await _own(session, courier_id, user, scope)
    zona = (
        await session.execute(
            select(Zona).where(Zona.id == zona_id, Zona.area_id == courier.area_id)
        )
    ).scalar_one_or_none()
    if zona is None:
        raise NotFoundError("Zona não encontrada.")

    team_price = dict(
        (
            await session.execute(
                select(TeamZona.team_id, TeamZona.preco_minimo_cents).where(
                    TeamZona.zona_id == zona_id
                )
            )
        ).all()
    )
    rows = (
        await session.execute(
            select(Courier.id, Courier.team_id, CourierZona.ativo, CourierZona.preco_cents)
            .outerjoin(
                CourierZona,
                (CourierZona.courier_id == Courier.id) & (CourierZona.zona_id == zona_id),
            )
            .where(
                Courier.area_id == courier.area_id,
                Courier.status == "active",
                Courier.id != courier.id,
                Courier.deleted_at.is_(None),
            )
        )
    ).all()
    others: list[int] = []
    for _cid, team_id, ativo, preco in rows:
        if ativo is False:
            continue
        price = preco if ativo is True and preco else team_price.get(team_id)
        if ativo is None and price is None:
            continue  # sem override e equipe sem preço para a zona: não atende
        if price is not None:
            others.append(int(price))
    others.sort()
    position = rank_position(preco_cents, others)
    total = len(others) + 1
    median = others[len(others) // 2] if others else None

    cheaper = None
    if position > 3 and len(others) >= 2:
        target = others[1]  # empatar com o 2º mais barato deixa em 2º/3º
        cheaper = {"preco_cents": target, "position": rank_position(target, others)}

    since = datetime.now(UTC) - timedelta(days=7)
    offers_7d = int(
        (
            await session.execute(
                select(func.count(func.distinct(DeliveryLocation.delivery_id)))
                .join(Delivery, Delivery.id == DeliveryLocation.delivery_id)
                .where(
                    DeliveryLocation.courier_id == courier.id,
                    DeliveryLocation.action.in_(("aceitou", "recusou_entrega")),
                    DeliveryLocation.recorded_at >= since,
                    Delivery.zona_id == zona_id,
                )
            )
        ).scalar_one()
        or 0
    )
    return {
        "zona_id": zona_id,
        "zona_nome": zona.name,
        "preco_cents": preco_cents,
        "position": position,
        "total": total,
        "median_cents": median,
        "offers_7d": offers_7d,
        "cheaper": cheaper,
    }


# ---------------------------------------------------------------------------
# Avaliação da coleta (entregador → loja)
# ---------------------------------------------------------------------------
class PickupRatingBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stars: int = Field(ge=1, le=5)
    reasons: list[str] = Field(default_factory=list, max_length=5)

    @field_validator("reasons")
    @classmethod
    def _known(cls, v: list[str]) -> list[str]:
        from app.ratings.models import PICKUP_REASONS

        bad = [r for r in v if r not in PICKUP_REASONS]
        if bad:
            raise ValueError("motivo_invalido")
        return list(dict.fromkeys(v))


def _rating_out(r) -> dict:  # noqa: ANN001
    return {"delivery_id": r.delivery_id, "stars": r.stars, "reasons": r.reasons or []}


@router.get("/{courier_id}/deliveries/{delivery_id}/pickup-rating")
async def get_pickup_rating(
    courier_id: int, delivery_id: int, user: CurrentUser, scope: AreaScopeDep, session: SessionDep
) -> dict | None:
    from app.ratings.models import CourierPickupRating

    courier = await _own(session, courier_id, user, scope)
    r = (
        await session.execute(
            select(CourierPickupRating).where(
                CourierPickupRating.delivery_id == delivery_id,
                CourierPickupRating.courier_id == courier.id,
            )
        )
    ).scalar_one_or_none()
    return _rating_out(r) if r else None


@router.post(
    "/{courier_id}/deliveries/{delivery_id}/pickup-rating", status_code=status.HTTP_201_CREATED
)
async def rate_pickup(
    courier_id: int,
    delivery_id: int,
    body: PickupRatingBody,
    user: CurrentUser,
    scope: AreaScopeDep,
    session: SessionDep,
) -> dict:
    """Uma avaliação por entrega, só do entregador da entrega e só depois da coleta."""
    from app.deliveries.models import Delivery
    from app.ratings.models import CourierPickupRating

    courier = await _own(session, courier_id, user, scope)
    d = (
        await session.execute(
            select(Delivery).where(
                Delivery.id == delivery_id,
                Delivery.courier_id == courier.id,
                Delivery.area_id == courier.area_id,
            )
        )
    ).scalar_one_or_none()
    if d is None:
        raise NotFoundError("Entrega não encontrada.")
    if d.collected_at is None:
        raise ConflictError("Avalie a coleta depois de coletar o pedido.")
    existing = (
        await session.execute(
            select(CourierPickupRating).where(CourierPickupRating.delivery_id == d.id)
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise ConflictError("Você já avaliou esta coleta.")
    r = CourierPickupRating(
        area_id=courier.area_id,
        delivery_id=d.id,
        courier_id=courier.id,
        merchant_id=d.merchant_id,
        stars=body.stars,
        reasons=body.reasons or None,
    )
    session.add(r)
    await session.commit()
    return _rating_out(r)


# ---------------------------------------------------------------------------
# Ajuda durante a corrida
# ---------------------------------------------------------------------------
class HelpBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    delivery_id: int | None = None
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)


@router.post("/{courier_id}/help")
async def ask_help(
    courier_id: int,
    body: HelpBody,
    request: Request,
    user: CurrentUser,
    scope: AreaScopeDep,
    session: SessionDep,
) -> dict:
    """Registra o pedido de ajuda (auditoria, visível ao admin da área) e devolve o contato
    de emergência para o app ligar ou mandar a localização. O próprio entregador cadastrou
    esse número; ele só volta para ele mesmo.
    """
    from app.audit.service import write_audit

    courier = await _own(session, courier_id, user, scope)
    await write_audit(
        session,
        actor_id=courier.id,
        actor_type="courier",
        action="courier.help_requested",
        area_id=courier.area_id,
        after={
            "delivery_id": body.delivery_id,
            "lat": round(body.lat, 5) if body.lat is not None else None,
            "lng": round(body.lng, 5) if body.lng is not None else None,
            "has_emergency_contact": bool(courier.emergency_contact_phone_e164),
        },
        ip=request.client.host if request.client else None,
    )
    await session.commit()
    return {
        "registered": True,
        "contact_name": courier.emergency_contact_name,
        "contact_phone_e164": courier.emergency_contact_phone_e164,
    }


# ---------------------------------------------------------------------------
# Contexto da oferta: distância até a coleta, valor por km e "encaixa na sua rota"
# ---------------------------------------------------------------------------
FIT_RADIUS_M = 1500  # coleta a até 1,5 km do destino da corrida em curso
SPEED_M_PER_MIN = 250  # ~15 km/h na cidade, de moto


def fit_minutes(gap_m: float) -> int:
    return max(1, round(gap_m / SPEED_M_PER_MIN))


@router.get("/{courier_id}/offers/{delivery_id}/context")
async def offer_context(
    courier_id: int,
    delivery_id: int,
    user: CurrentUser,
    scope: AreaScopeDep,
    session: SessionDep,
) -> dict:
    """Só para a oferta aberta para este entregador agora (índice reverso do Redis,
    ADR-104); fora disso, 404. Não devolve endereço do cliente (RN-013), só distâncias.
    """
    from app.core.redis import get_redis_client
    from app.deliveries.models import Delivery
    from app.dispatch.offer_state import active_offer_for_courier

    courier = await _own(session, courier_id, user, scope)
    try:
        offered = await active_offer_for_courier(get_redis_client(), courier.id)
    except Exception:  # noqa: BLE001 — Redis fora: sem contexto, a oferta segue normal
        offered = None
    if offered != delivery_id:
        raise NotFoundError("Oferta não encontrada.")
    d = (
        await session.execute(
            select(Delivery).where(Delivery.id == delivery_id, Delivery.area_id == courier.area_id)
        )
    ).scalar_one_or_none()
    if d is None:
        raise NotFoundError("Oferta não encontrada.")

    me = (
        (float(courier.lat), float(courier.lng))
        if courier.lat is not None and courier.lng is not None
        else None
    )
    to_pickup = (
        int(haversine_m(me[0], me[1], d.pickup_lat, d.pickup_lng))
        if me and d.pickup_lat is not None and d.pickup_lng is not None
        else None
    )
    total_m = (to_pickup or 0) + (d.distance_m or 0)
    per_km = (
        int(round((d.price_cents or 0) / (total_m / 1000)))
        if d.price_cents and total_m >= 300
        else None
    )

    fits = None
    current = (
        await session.execute(
            select(Delivery)
            .where(
                Delivery.courier_id == courier.id,
                Delivery.state.in_(("ACEITA", "COLETADA")),
                Delivery.id != delivery_id,
            )
            .order_by(Delivery.accepted_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if (
        current is not None
        and current.dropoff_lat is not None
        and current.dropoff_lng is not None
        and d.pickup_lat is not None
        and d.pickup_lng is not None
    ):
        gap = haversine_m(current.dropoff_lat, current.dropoff_lng, d.pickup_lat, d.pickup_lng)
        if gap <= FIT_RADIUS_M:
            fits = {
                "current_delivery_id": current.id,
                "gap_m": int(gap),
                "minutes": fit_minutes(gap),
            }
    return {
        "delivery_id": d.id,
        "to_pickup_m": to_pickup,
        "total_m": total_m or None,
        "per_km_cents": per_km,
        "fits_route": fits,
    }
