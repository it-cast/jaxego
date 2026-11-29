"""Leituras agregadas da loja para o layout v4 (balcão + financeiro).

Só leitura, sempre filtrado pela loja autenticada (`merchant_scope`: area_id +
merchant_id no WHERE — sem IDOR por construção). Nenhum dado de destinatário sai
daqui além do bairro (RN-013: endereço completo fica no detalhe da entrega).

- `GET /v1/merchants/me/turno`  — régua do turno (entregas do dia com horários
  de aceite/coleta/entrega), entregadores online na área e a última entrega
  (para "Repetir a última entrega" na barra de comando).
- `GET /v1/merchants/me/financeiro/resumo?competencia=YYYY-MM` — totais do mês,
  ponto de virada avulso x assinatura, projeção do mês e frete médio por bairro.
- `POST /v1/merchants/me/rota` — geocodifica o destino digitado e mede a rota a
  partir da loja (mapa A → B e "2,4 km, cerca de 9 min" na tela Chamar).
- `GET /v1/merchants/me/deliveries/{id}/linha` — horários das etapas e resumo da comprovação.
- `GET /v1/merchants/me/financeiro/export.csv?competencia=YYYY-MM` — as entregas
  do mês em CSV (separador `;`, decimal com vírgula, como o Excel pt-BR abre).
"""

from __future__ import annotations

import calendar
import csv
import io
import math
from datetime import UTC, datetime, timedelta
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ValidationAppError
from app.couriers.models import Courier
from app.db.mixins import ensure_aware_utc
from app.db.session import get_session
from app.deliveries.dependencies import MerchantScopeDep
from app.deliveries.models import Delivery
from app.merchants.models import Merchant, MerchantSubscription
from app.neighborhoods.models import Neighborhood
from app.plans.models import SubscriptionPlan

router = APIRouter(prefix="/merchants/me", tags=["merchants-insights"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]

# O piloto é Pádua (RJ). Dia e turno são contados no horário de Brasília.
LOCAL_TZ = ZoneInfo("America/Sao_Paulo")

# Estados que não contam como entrega feita (não geram taxa nem frete).
_NOT_DONE = ("CANCELADA", "AGUARDANDO_PAGAMENTO")


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------
class TurnoItem(BaseModel):
    id: int
    public_token: str
    reference_number: str | None
    state: str
    courier_name: str | None
    neighborhood_name: str | None
    price_cents: int | None
    created_at: str | None
    scheduled_at: str | None
    accepted_at: str | None
    collected_at: str | None
    delivered_at: str | None
    cancelled_at: str | None


class UltimaEntrega(BaseModel):
    id: int
    dropoff_address: str
    dropoff_number: str | None
    dropoff_neighborhood_id: int
    neighborhood_name: str | None
    recipient_name: str | None
    created_at: str | None


class TurnoOut(BaseModel):
    day_start: str
    day_end: str
    now: str
    items: list[TurnoItem]
    couriers_online: int
    last_delivery: UltimaEntrega | None
    store_lat: float | None = None
    store_lng: float | None = None


class PlanoCusto(BaseModel):
    code: str
    name: str
    price_monthly_cents: int
    fee_per_delivery_cents: int
    cost_at_count_cents: int
    cost_at_projection_cents: int
    is_current: bool


class PontoDeVirada(BaseModel):
    """Quando a assinatura passa a compensar frente ao plano atual (avulso)."""

    current_plan_code: str
    target_plan_code: str
    target_plan_name: str
    target_price_monthly_cents: int
    current_fee_per_delivery_cents: int
    break_even_count: int
    remaining: int
    reached: bool


class FretePorBairro(BaseModel):
    neighborhood_id: int
    neighborhood_name: str
    deliveries: int
    avg_price_cents: int


class FinanceiroResumoOut(BaseModel):
    competencia: str
    deliveries: int
    fee_total_cents: int
    freight_total_cents: int
    days_elapsed: int
    days_in_month: int
    projected_deliveries: int
    projected_fee_cents: int
    plans: list[PlanoCusto]
    ponto_de_virada: PontoDeVirada | None
    frete_por_bairro: list[FretePorBairro]


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _iso(value: datetime | None) -> str | None:
    return ensure_aware_utc(value).isoformat() if value is not None else None


def _competence_window(competencia: str) -> tuple[datetime, datetime]:
    """[início, fim) do mês no horário local, em UTC."""
    try:
        year_s, month_s = competencia.split("-")
        year, month = int(year_s), int(month_s)
        if not (1 <= month <= 12 and 2000 <= year <= 2100):
            raise ValueError
    except ValueError as exc:
        raise ValidationAppError("Competência inválida. Use AAAA-MM.") from exc
    start = datetime(year, month, 1, tzinfo=LOCAL_TZ)
    end = datetime(year + (month // 12), (month % 12) + 1, 1, tzinfo=LOCAL_TZ)
    return start.astimezone(UTC), end.astimezone(UTC)


def _current_competence(now: datetime) -> str:
    local = now.astimezone(LOCAL_TZ)
    return f"{local.year:04d}-{local.month:02d}"


def _plan_unit_fee(plan: SubscriptionPlan) -> int:
    """Custo da plataforma por entrega no plano (taxa + taxa de serviço)."""
    return int(plan.fee_cents or 0) + int(plan.taxa_servico_cents or 0)


async def _current_plan(
    session: AsyncSession, *, area_id: int, merchant_id: int
) -> SubscriptionPlan | None:
    stmt = (
        select(SubscriptionPlan)
        .join(MerchantSubscription, MerchantSubscription.plan_id == SubscriptionPlan.id)
        .where(
            MerchantSubscription.merchant_id == merchant_id,
            MerchantSubscription.area_id == area_id,
            MerchantSubscription.status == "active",
        )
        .order_by(MerchantSubscription.id.desc())
        .limit(1)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


def ponto_de_virada(
    current: SubscriptionPlan | None,
    plans: list[SubscriptionPlan],
    count: int,
) -> PontoDeVirada | None:
    """Menor plano com mensalidade que fica mais barato que o atual em N entregas.

    break_even = ceil(mensalidade / (taxa_atual − taxa_alvo)). Sem plano atual, sem
    taxa por entrega no atual ou sem plano mais barato por entrega → None.
    """
    if current is None:
        return None
    cur_fee = _plan_unit_fee(current)
    best: tuple[int, SubscriptionPlan] | None = None
    for plan in plans:
        if plan.id == current.id or plan.price_monthly_cents <= current.price_monthly_cents:
            continue
        saving = cur_fee - _plan_unit_fee(plan)
        if saving <= 0:
            continue
        extra_monthly = plan.price_monthly_cents - current.price_monthly_cents
        n = math.ceil(extra_monthly / saving)
        if best is None or n < best[0]:
            best = (n, plan)
    if best is None:
        return None
    n, plan = best
    return PontoDeVirada(
        current_plan_code=current.code,
        target_plan_code=plan.code,
        target_plan_name=plan.name,
        target_price_monthly_cents=plan.price_monthly_cents,
        current_fee_per_delivery_cents=cur_fee,
        break_even_count=n,
        remaining=max(n - count, 0),
        reached=count >= n,
    )


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------
@router.get("/turno", response_model=TurnoOut)
async def get_turno(session: SessionDep, scope: MerchantScopeDep) -> TurnoOut:
    """Régua do turno: entregas do dia (criadas ou agendadas para hoje)."""
    now = datetime.now(UTC)
    local_now = now.astimezone(LOCAL_TZ)
    day_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
    day_end = day_start + timedelta(days=1)
    start_utc, end_utc = day_start.astimezone(UTC), day_end.astimezone(UTC)

    stmt = (
        select(Delivery, Courier.full_name, Neighborhood.name)
        .outerjoin(Courier, Courier.id == Delivery.courier_id)
        .outerjoin(Neighborhood, Neighborhood.id == Delivery.dropoff_neighborhood_id)
        .where(
            Delivery.area_id == scope.area_id,
            Delivery.merchant_id == scope.merchant_id,
            (
                and_(Delivery.created_at >= start_utc, Delivery.created_at < end_utc)
                | and_(Delivery.scheduled_at >= start_utc, Delivery.scheduled_at < end_utc)
            ),
        )
        .order_by(Delivery.created_at.asc())
        .limit(300)
    )
    rows = (await session.execute(stmt)).all()
    items = [
        TurnoItem(
            id=d.id,
            public_token=d.public_token,
            reference_number=d.reference_number,
            state=d.state,
            courier_name=(name.split(" ")[0] if name else None),  # só o primeiro nome
            neighborhood_name=nbhd,
            price_cents=d.price_cents,
            created_at=_iso(d.created_at),
            scheduled_at=_iso(d.scheduled_at),
            accepted_at=_iso(d.accepted_at),
            collected_at=_iso(d.collected_at),
            delivered_at=_iso(d.delivered_at),
            cancelled_at=_iso(d.cancelled_at),
        )
        for d, name, nbhd in rows
    ]

    online = (
        await session.execute(
            select(func.count(Courier.id)).where(
                Courier.area_id == scope.area_id,
                Courier.is_online.is_(True),
                Courier.status == "active",
            )
        )
    ).scalar_one()

    last_row = (
        await session.execute(
            select(Delivery, Neighborhood.name)
            .outerjoin(Neighborhood, Neighborhood.id == Delivery.dropoff_neighborhood_id)
            .where(
                Delivery.area_id == scope.area_id,
                Delivery.merchant_id == scope.merchant_id,
                Delivery.state != "AGUARDANDO_PAGAMENTO",
                Delivery.anonymized_at.is_(None),
            )
            .order_by(Delivery.id.desc())
            .limit(1)
        )
    ).first()
    last: UltimaEntrega | None = None
    if last_row is not None:
        d, nbhd = last_row
        recipient_name = None
        if d.recipient_id is not None:
            from app.deliveries.models import Recipient

            rec = await session.get(Recipient, d.recipient_id)
            recipient_name = rec.name.split(" ")[0] if rec and rec.name else None
        last = UltimaEntrega(
            id=d.id,
            dropoff_address=d.dropoff_address,
            dropoff_number=d.dropoff_number,
            dropoff_neighborhood_id=d.dropoff_neighborhood_id,
            neighborhood_name=nbhd,
            recipient_name=recipient_name,
            created_at=_iso(d.created_at),
        )

    merchant = await session.get(Merchant, scope.merchant_id)
    return TurnoOut(
        store_lat=merchant.lat if merchant else None,
        store_lng=merchant.lng if merchant else None,
        day_start=start_utc.isoformat(),
        day_end=end_utc.isoformat(),
        now=now.isoformat(),
        items=items,
        couriers_online=int(online or 0),
        last_delivery=last,
    )


async def _month_deliveries(
    session: AsyncSession, scope, start: datetime, end: datetime
) -> list[tuple[Delivery, str | None]]:
    stmt = (
        select(Delivery, Neighborhood.name)
        .outerjoin(Neighborhood, Neighborhood.id == Delivery.dropoff_neighborhood_id)
        .where(
            Delivery.area_id == scope.area_id,
            Delivery.merchant_id == scope.merchant_id,
            Delivery.created_at >= start,
            Delivery.created_at < end,
            Delivery.state.not_in(_NOT_DONE),
        )
        .order_by(Delivery.created_at.asc())
    )
    return [(d, n) for d, n in (await session.execute(stmt)).all()]


@router.get("/financeiro/resumo", response_model=FinanceiroResumoOut)
async def get_financeiro_resumo(
    session: SessionDep,
    scope: MerchantScopeDep,
    competencia: Annotated[str | None, Query(pattern=r"^\d{4}-\d{2}$")] = None,
) -> FinanceiroResumoOut:
    now = datetime.now(UTC)
    comp = competencia or _current_competence(now)
    start, end = _competence_window(comp)
    rows = await _month_deliveries(session, scope, start, end)

    count = len(rows)
    fee_total = sum(int(d.fee_cents or 0) for d, _ in rows)
    freight_total = sum(int(d.price_cents or 0) for d, _ in rows)

    local_start = start.astimezone(LOCAL_TZ)
    days_in_month = calendar.monthrange(local_start.year, local_start.month)[1]
    if now >= end:
        days_elapsed = days_in_month
    elif now < start:
        days_elapsed = 0
    else:
        days_elapsed = (now.astimezone(LOCAL_TZ).date() - local_start.date()).days + 1
    projected = (
        count if days_elapsed in (0, days_in_month) else round(count * days_in_month / days_elapsed)
    )
    avg_fee = fee_total / count if count else 0
    projected_fee = round(avg_fee * projected)

    plans = list(
        (
            await session.execute(
                select(SubscriptionPlan)
                .where(SubscriptionPlan.is_active.is_(True))
                .order_by(SubscriptionPlan.sort_order)
            )
        ).scalars()
    )
    current = await _current_plan(session, area_id=scope.area_id, merchant_id=scope.merchant_id)
    plan_costs = [
        PlanoCusto(
            code=p.code,
            name=p.name,
            price_monthly_cents=p.price_monthly_cents,
            fee_per_delivery_cents=_plan_unit_fee(p),
            cost_at_count_cents=p.price_monthly_cents + _plan_unit_fee(p) * count,
            cost_at_projection_cents=p.price_monthly_cents + _plan_unit_fee(p) * projected,
            is_current=current is not None and p.id == current.id,
        )
        for p in plans
    ]

    by_nbhd: dict[int, list[int]] = {}
    names: dict[int, str] = {}
    for d, nbhd in rows:
        if d.price_cents is None:
            continue
        by_nbhd.setdefault(d.dropoff_neighborhood_id, []).append(int(d.price_cents))
        names[d.dropoff_neighborhood_id] = nbhd or "Bairro sem nome"
    frete = sorted(
        (
            FretePorBairro(
                neighborhood_id=nid,
                neighborhood_name=names[nid],
                deliveries=len(vals),
                avg_price_cents=round(sum(vals) / len(vals)),
            )
            for nid, vals in by_nbhd.items()
        ),
        key=lambda f: (-f.deliveries, f.neighborhood_name),
    )

    return FinanceiroResumoOut(
        competencia=comp,
        deliveries=count,
        fee_total_cents=fee_total,
        freight_total_cents=freight_total,
        days_elapsed=days_elapsed,
        days_in_month=days_in_month,
        projected_deliveries=projected,
        projected_fee_cents=projected_fee,
        plans=plan_costs,
        ponto_de_virada=ponto_de_virada(current, plans, count),
        frete_por_bairro=frete,
    )


_PAYMENT_LABEL = {"direct": "Direto", "pix": "Pix", "card": "Cartão"}


def _brl(cents: int | None) -> str:
    if cents is None:
        return ""
    return f"{cents / 100:.2f}".replace(".", ",")


def _csv_safe(value: str | None) -> str:
    """Evita injeção de fórmula ao abrir no Excel (=, +, -, @ no início)."""
    if not value:
        return ""
    return "'" + value if value[0] in "=+-@\t\r" else value


@router.get("/financeiro/export.csv")
async def export_financeiro_csv(
    session: SessionDep,
    scope: MerchantScopeDep,
    competencia: Annotated[str | None, Query(pattern=r"^\d{4}-\d{2}$")] = None,
) -> Response:
    now = datetime.now(UTC)
    comp = competencia or _current_competence(now)
    start, end = _competence_window(comp)
    rows = await _month_deliveries(session, scope, start, end)

    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=";", lineterminator="\r\n")
    writer.writerow(
        ["Entrega", "Referência", "Data", "Bairro", "Situação", "Pagamento", "Frete (R$)", "Taxa (R$)"]
    )
    for d, nbhd in rows:
        local = ensure_aware_utc(d.created_at).astimezone(LOCAL_TZ) if d.created_at else None
        writer.writerow(
            [
                d.id,
                _csv_safe(d.reference_number),
                local.strftime("%d/%m/%Y %H:%M") if local else "",
                _csv_safe(nbhd),
                d.state,
                _PAYMENT_LABEL.get(d.payment_method, d.payment_method),
                _brl(d.price_cents),
                _brl(d.fee_cents),
            ]
        )
    # BOM para o Excel reconhecer UTF-8 (acentos).
    body = "﻿" + buf.getvalue()
    return Response(
        content=body.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="jaxego-financeiro-{comp}.csv"'},
    )


# ---------------------------------------------------------------------------
# Rota da chamada (layout v4, Loja · Chamar: mapa A → B, distância e tempo)
# ---------------------------------------------------------------------------
class RotaBody(BaseModel):
    dropoff_address: str = Field(min_length=3, max_length=255)
    dropoff_number: str | None = Field(default=None, max_length=20)
    dropoff_neighborhood_id: int | None = Field(default=None, gt=0)
    cep: str | None = Field(default=None, max_length=10)


class RotaOut(BaseModel):
    store_lat: float | None
    store_lng: float | None
    dropoff_lat: float | None
    dropoff_lng: float | None
    distance_m: int | None
    duration_s: int | None
    degraded: bool = False


@router.post("/rota", response_model=RotaOut)
async def post_rota(body: RotaBody, session: SessionDep, scope: MerchantScopeDep) -> RotaOut:
    """Geocodifica o destino e mede a rota a partir da loja. Nunca falha: sem
    geocodificação, devolve só o que souber (o formulário segue sem o mapa)."""
    from app.areas.models import Area
    from app.integrations.factory import get_geocoding_adapter, get_routing_adapter

    merchant = await session.get(Merchant, scope.merchant_id)
    store = (
        (merchant.lat, merchant.lng)
        if merchant is not None and merchant.lat is not None and merchant.lng is not None
        else None
    )
    out = RotaOut(
        store_lat=store[0] if store else None,
        store_lng=store[1] if store else None,
        dropoff_lat=None,
        dropoff_lng=None,
        distance_m=None,
        duration_s=None,
    )
    nbhd = None
    if body.dropoff_neighborhood_id is not None:
        nbhd = await session.get(Neighborhood, body.dropoff_neighborhood_id)
        if nbhd is not None and nbhd.area_id != scope.area_id:
            nbhd = None  # bairro de outra área: ignora (sem vazar existência)
    area = await session.get(Area, scope.area_id)
    parts = [
        body.dropoff_address,
        body.dropoff_number,
        nbhd.name if nbhd else None,
        body.cep,
        area.name if area else None,
    ]
    try:
        geo = await get_geocoding_adapter().geocode(", ".join(p for p in parts if p))
    except Exception:  # adapter fora do ar — o formulário segue sem o mapa
        geo = None
    if geo is None:
        return out
    out.dropoff_lat, out.dropoff_lng = geo.lat, geo.lng
    if store is not None:
        route = await get_routing_adapter().route(origin=store, dest=(geo.lat, geo.lng))
        out.distance_m, out.duration_s, out.degraded = (
            route.distance_m,
            route.duration_s,
            route.degraded,
        )
    return out


# ---------------------------------------------------------------------------
# A linha da entrega (layout v4, Loja · Entrega): horários e comprovação resumida
# ---------------------------------------------------------------------------
class ProvaResumo(BaseModel):
    foto: bool
    gps_distancia_m: int | None


class LinhaOut(BaseModel):
    created_at: str | None
    accepted_at: str | None
    accept_seconds: int | None
    collected_at: str | None
    delivered_at: str | None
    finalized_at: str | None
    cancelled_at: str | None
    coleta: ProvaResumo | None
    entrega: ProvaResumo | None


def _iso(dt: datetime | None) -> str | None:
    return ensure_aware_utc(dt).isoformat() if dt is not None else None


@router.get("/deliveries/{delivery_id}/linha", response_model=LinhaOut)
async def get_linha(delivery_id: int, session: SessionDep, scope: MerchantScopeDep) -> LinhaOut:
    """Horários de cada etapa e resumo da comprovação. Só da loja autenticada (404 se não for)."""
    from app.core.exceptions import NotFoundError
    from app.proofs.models import DeliveryProof

    d = (
        await session.execute(
            select(Delivery).where(
                Delivery.id == delivery_id,
                Delivery.merchant_id == scope.merchant_id,
                Delivery.area_id == scope.area_id,
            )
        )
    ).scalar_one_or_none()
    if d is None:
        raise NotFoundError("Entrega não encontrada.")
    proofs = (
        (await session.execute(select(DeliveryProof).where(DeliveryProof.delivery_id == d.id)))
        .scalars()
        .all()
    )

    def resumo(kind: str) -> ProvaResumo | None:
        p = next((x for x in proofs if x.proof_kind == kind), None)
        if p is None:
            return None
        return ProvaResumo(
            foto=p.storage_key is not None,
            gps_distancia_m=round(p.distance_m) if p.distance_m is not None else None,
        )

    accept_s = None
    if d.accepted_at is not None and d.created_at is not None:
        accept_s = max(
            0, int((ensure_aware_utc(d.accepted_at) - ensure_aware_utc(d.created_at)).total_seconds())
        )
    return LinhaOut(
        created_at=_iso(d.created_at),
        accepted_at=_iso(d.accepted_at),
        accept_seconds=accept_s,
        collected_at=_iso(d.collected_at),
        delivered_at=_iso(d.delivered_at),
        finalized_at=_iso(d.finalized_at),
        cancelled_at=_iso(d.cancelled_at),
        coleta=resumo("pickup"),
        entrega=resumo("delivery"),
    )
