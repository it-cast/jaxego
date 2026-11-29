"""/v1/courier/deliveries/{id}/confirm-code — comprovação por código (layout v4, frente D).

O entregador autenticado digita o código que o cliente passou. Ownership na query
(`get_delivery_for_courier`) → 404 para quem não é o entregador da entrega. Resposta
de sucesso igual à da foto (`ProofResponse`), com a entrega já FINALIZADA na hora, como
o fluxo da foto faz.

Erros:
- 422 `{"detail": "codigo_invalido", "error": {...,"attempts_left": n}}` — código errado.
- 429 `{"detail": "codigo_bloqueado", ...}` — 5 erradas; a loja libera no manual-release.
- 409 `codigo_indisponivel` — fora de COLETADA.

A tentativa errada é COMMITADA antes da resposta para o contador valer entre pedidos.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import _error_payload
from app.db.session import get_session
from app.dispatch.dependencies import CourierScopeDep
from app.proofs import service
from app.proofs.code import CodeInvalidError, CodeLockedError, confirm_code
from app.proofs.schemas import ConfirmCodeRequest, ProofResponse

router = APIRouter(prefix="/courier", tags=["proofs"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]


def _client_ip(request: Request) -> str | None:
    return request.client.host if request.client else None


def _erro_codigo(exc: CodeInvalidError | CodeLockedError) -> JSONResponse:
    import structlog

    request_id = structlog.contextvars.get_contextvars().get("request_id")
    body = {
        "detail": exc.code,
        **_error_payload(exc.code, exc.message, request_id, getattr(exc, "extra", None)),
    }
    return JSONResponse(status_code=exc.status_code, content=body)


@router.post("/deliveries/{delivery_id}/confirm-code", response_model=ProofResponse)
async def confirm_delivery_code(
    delivery_id: int,
    body: ConfirmCodeRequest,
    request: Request,
    scope: CourierScopeDep,
    session: SessionDep,
):
    delivery = await service.get_delivery_for_courier(
        session, delivery_id=delivery_id, courier_id=scope.courier_id
    )
    ip = _client_ip(request)
    try:
        await confirm_code(
            session,
            delivery=delivery,
            actor_user_id=scope.user_id,
            code=body.code,
            ip=ip,
            lat=body.lat,
            lng=body.lng,
        )
    except (CodeInvalidError, CodeLockedError) as exc:
        await session.commit()  # o contador de tentativas precisa persistir
        return _erro_codigo(exc)

    from app.deliveries.service import transition
    from app.merchants.credit import reconcile_delivery_credit

    await transition(
        session,
        delivery=delivery,
        to_state="FINALIZADA",
        actor_id=scope.user_id,
        reason="immediate_finalize",
        ip=ip,
    )
    await reconcile_delivery_credit(session, delivery=delivery)
    await session.commit()

    from app.notifications.dispatcher import enqueue_notification
    from app.workers.payout import enqueue_payout

    await enqueue_payout(delivery.id)
    await enqueue_notification(delivery_id=delivery.id, moment="delivered")
    return ProofResponse(
        delivery_id=delivery.id, state=delivery.state, geofence_ok=True, low_confidence=False
    )


__all__ = ["router"]
