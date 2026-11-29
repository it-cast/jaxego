"""GET /v1/public/tracking/{public_token} — tracking WITHOUT auth (TH-3 / TH-6).

# público: this is the ONLY unauthenticated read endpoint. Access is by the opaque,
non-sequential `public_token` (Crockford 26ch ≈130 bits — `_new_public_token`), not
a credential. An invalid token → 404 GENÉRICO (anti-enumeração — never reveals
existence). Rate-limited per IP (TH-6). The response is built by `serialize_public`,
which minimises PII by state (RN-013/RN-022) — the courier is anonymous, the dropoff
address only appears after COLETADA, and no recipient phone is ever emitted publicly.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import AppError, NotFoundError
from app.core.ratelimit import SlidingWindowLimiter, _client_ip
from app.couriers.models import Courier
from app.db.session import get_session
from app.deliveries.models import Delivery, DeliveryStateTransition
from app.merchants.models import Merchant
from app.tracking.serializer import NOTE_STATES, serialize_public

router = APIRouter(prefix="/public", tags=["public-tracking"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]

# Public tracking: 60/min per IP — anti-enumeration without hurting a real viewer
# refreshing every ~60s (TH-6). In-process limiter (pilot scale).
public_tracking_limiter = SlidingWindowLimiter(limit=60, window=timedelta(minutes=1))


async def public_tracking_rate_limit(request: Request) -> None:
    """Per-IP rate limit for the public tracker (TH-6)."""
    public_tracking_limiter.check(_client_ip(request))


async def _build_timeline(session: AsyncSession, delivery_id: int) -> list[dict[str, object]]:
    """Ordered (to_state, at) milestones from the append-only history (no N+1)."""
    stmt = (
        select(DeliveryStateTransition.to_state, DeliveryStateTransition.created_at)
        .where(DeliveryStateTransition.delivery_id == delivery_id)
        .order_by(DeliveryStateTransition.created_at.asc())
    )
    rows = (await session.execute(stmt)).all()
    return [
        {"state": to_state, "at": created_at.isoformat() if created_at else None}
        for to_state, created_at in rows
    ]


@router.get(
    "/tracking/{public_token}",
    dependencies=[Depends(public_tracking_rate_limit)],
)
async def public_tracking(public_token: str, session: SessionDep) -> dict[str, object]:
    """Public, token-only tracking. Invalid token → 404 genérico (anti-enumeração)."""
    delivery = (
        (await session.execute(select(Delivery).where(Delivery.public_token == public_token)))
        .scalars()
        .first()
    )
    if delivery is None:
        # Generic 404 — never reveals whether the token exists (TH-3 / TH-6).
        raise NotFoundError("Acompanhamento não encontrado.")

    timeline = await _build_timeline(session, delivery.id)
    # Posição (a última do entregador desde o aceite) + previsão — layout v4.
    from app.tracking.live import ao_vivo

    vivo = await ao_vivo(session, delivery=delivery)
    loc = vivo.posicao

    courier = None
    if delivery.courier_id is not None:
        courier = await session.get(Courier, delivery.courier_id)
    merchant = await session.get(Merchant, delivery.merchant_id)

    return serialize_public(
        state=delivery.state,
        timeline=timeline,
        eta_seconds=None,
        eta_minutes=vivo.eta_minutes,
        dropoff_neighborhood_id=delivery.dropoff_neighborhood_id,
        dropoff_address=delivery.dropoff_address,
        dropoff_number=delivery.dropoff_number,
        dropoff_complement=delivery.dropoff_complement,
        courier_vehicle_type=courier.vehicle_type if courier else None,
        courier_vehicle_color=getattr(courier, "vehicle_color", None) if courier else None,
        courier_vehicle_model=getattr(courier, "vehicle_model", None) if courier else None,
        courier_vehicle_plate=courier.vehicle_plate if courier else None,
        last_lat=loc.lat if loc else None,
        last_lng=loc.lng if loc else None,
        position_updated_at=loc.at.isoformat() if loc else None,
        confirmation_code=delivery.confirmation_code,
        merchant_trade_name=merchant.trade_name if merchant else None,
        recipient_note=delivery.recipient_note,
        receipt_method=delivery.receipt_method,
        amount_due_cents=delivery.declared_value_cents,
        proof_method=delivery.proof_method,
        store_lat=delivery.pickup_lat,
        store_lng=delivery.pickup_lng,
        dropoff_lat=delivery.dropoff_lat,
        dropoff_lng=delivery.dropoff_lng,
    )


# "Avise o entregador": 10/min por IP — o botão é tocado uma ou duas vezes por pedido.
public_note_limiter = SlidingWindowLimiter(limit=10, window=timedelta(minutes=1))


async def public_note_rate_limit(request: Request) -> None:
    public_note_limiter.check(_client_ip(request))


class RecipientNoteBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["vou_descer", "deixar_portaria"]


@router.post(
    "/tracking/{public_token}/note",
    dependencies=[Depends(public_note_rate_limit)],
)
async def public_tracking_note(
    public_token: str, body: RecipientNoteBody, session: SessionDep
) -> dict[str, object]:
    """O destinatário avisa o entregador (vou descer / deixar na portaria).

    Mesmo 404 genérico do GET. Só enquanto a corrida anda (ACEITA/COLETADA); fora
    disso 409. O recado aparece na entrega do entregador como `recipient_note`.
    """
    delivery = (
        (await session.execute(select(Delivery).where(Delivery.public_token == public_token)))
        .scalars()
        .first()
    )
    if delivery is None:
        raise NotFoundError("Acompanhamento não encontrado.")
    if delivery.state not in NOTE_STATES:
        raise ConflictNoteError()
    delivery.recipient_note = body.kind
    delivery.recipient_note_at = datetime.now(UTC)
    await session.commit()
    if delivery.courier_id is not None:
        await _push_note_to_courier(delivery.id, delivery.courier_id, body.kind)
    return {"note": body.kind, "at": delivery.recipient_note_at.isoformat()}


class ConflictNoteError(AppError):
    status_code = 409
    code = "aviso_indisponivel"

    def __init__(self) -> None:
        super().__init__("O aviso só pode ser mandado enquanto o entregador está a caminho.")


async def _push_note_to_courier(delivery_id: int, courier_id: int, kind: str) -> None:
    """Best-effort: o app também mostra o recado ao recarregar a entrega."""
    import structlog

    log = structlog.get_logger("tracking.public")
    try:
        from app.notifications.courier_push import push_recipient_note

        await push_recipient_note(delivery_id=delivery_id, courier_id=courier_id, kind=kind)
    except Exception as exc:  # noqa: BLE001 — o recado já está gravado; push é extra
        log.info("note.push_skipped", delivery_id=delivery_id, error=type(exc).__name__)


__all__ = ["router"]
