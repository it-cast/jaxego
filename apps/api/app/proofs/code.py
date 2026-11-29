"""Comprovação por código do cliente (layout v4, frente D).

O destinatário vê no rastreio (`/r/:token`, a partir de COLETADA) um código de 4
dígitos e o diz ao entregador na porta. O entregador digita; código certo → ENTREGUE
pelo `transition()` único (e o router finaliza na hora, como na foto).

- Vale para qualquer `proof_method`: o código prova presença tanto quanto a foto. Em
  `proof_method == "code"` é a ÚNICA forma (a foto de entrega é recusada no serviço da
  foto — `CodeRequiredError`).
- Só em COLETADA (a máquina recusaria ENTREGUE antes disso; aqui a mensagem é clara).
- Tentativas erradas ficam gravadas como `DeliveryProof(method="code", geofence_ok=False)`
  e são COMMITADAS pelo router antes de responder 422 — senão o rollback apagaria o
  contador. Na 5ª errada a entrega trava (429); a loja libera pelo `manual-release`.
- Comparação em tempo constante (`hmac.compare_digest`). O código NUNCA vai para log
  nem para a resposta do entregador (A09).
"""

from __future__ import annotations

import hmac
from datetime import UTC, datetime

import structlog
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import AppError
from app.deliveries.models import Delivery
from app.deliveries.service import transition
from app.proofs.models import DeliveryProof

logger = structlog.get_logger("proofs.code")

CODE_MAX_ATTEMPTS = 5


class CodeInvalidError(AppError):
    """Código errado (422). `attempts_left` ajuda a tela a avisar antes de travar."""

    status_code = 422
    code = "codigo_invalido"

    def __init__(self, *, attempts_left: int) -> None:
        self.attempts_left = attempts_left
        super().__init__(
            "Código não confere. Peça ao cliente para conferir os 4 dígitos no link do pedido."
        )
        self.extra = {"attempts_left": attempts_left}


class CodeLockedError(AppError):
    """5 tentativas erradas — trava até a loja liberar (429)."""

    status_code = 429
    code = "codigo_bloqueado"

    def __init__(self) -> None:
        super().__init__(
            "Muitas tentativas com o código. Ligue para a loja para liberar a entrega."
        )


class CodeNotAvailableError(AppError):
    """A entrega não está em COLETADA (ou não tem código)."""

    status_code = 409
    code = "codigo_indisponivel"

    def __init__(self) -> None:
        super().__init__("O código só vale depois da coleta, na porta do cliente.")


class CodeRequiredError(AppError):
    """A loja pediu comprovação por código: a foto de entrega não basta."""

    status_code = 409
    code = "codigo_obrigatorio"

    def __init__(self) -> None:
        super().__init__("Esta loja pede o código do cliente para finalizar a entrega.")


async def failed_code_attempts(session: AsyncSession, *, delivery_id: int) -> int:
    stmt = select(func.count(DeliveryProof.id)).where(
        DeliveryProof.delivery_id == delivery_id,
        DeliveryProof.proof_kind == "delivery",
        DeliveryProof.method == "code",
        DeliveryProof.geofence_ok.is_(False),
    )
    return int((await session.execute(stmt)).scalar_one())


def _normalise(code: str) -> str:
    return "".join(ch for ch in code if ch.isdigit())


async def confirm_code(
    session: AsyncSession,
    *,
    delivery: Delivery,
    actor_user_id: int | None,
    code: str,
    ip: str | None,
    lat: float | None = None,
    lng: float | None = None,
) -> None:
    """Código certo → registra a prova e ENTREGUE. Errado → grava a tentativa e levanta.

    O chamador decide o commit: em `CodeInvalidError`/`CodeLockedError` ele deve
    COMMITAR (o contador precisa persistir) antes de responder.
    """
    if delivery.state != "COLETADA" or not delivery.confirmation_code:
        raise CodeNotAvailableError()

    prior = await failed_code_attempts(session, delivery_id=delivery.id)
    if prior >= CODE_MAX_ATTEMPTS:
        raise CodeLockedError()

    now = datetime.now(UTC)
    if hmac.compare_digest(_normalise(code), delivery.confirmation_code):
        session.add(
            DeliveryProof(
                area_id=delivery.area_id,
                delivery_id=delivery.id,
                proof_kind="delivery",
                method="code",
                storage_key=None,
                geofence_ok=True,
                low_confidence=False,
                gps_lat=lat,
                gps_lng=lng,
                created_at=now,
            )
        )
        await session.flush()
        await transition(
            session,
            delivery=delivery,
            to_state="ENTREGUE",
            actor_id=actor_user_id,
            actor_type="courier",
            reason="confirmation_code",
            gps=(lat, lng) if lat is not None and lng is not None else None,
            ip=ip,
        )
        from app.tracking.service import ACTION_ENTREGOU, log_courier_action

        await log_courier_action(
            session,
            area_id=delivery.area_id,
            delivery_id=delivery.id,
            courier_id=delivery.courier_id,
            action=ACTION_ENTREGOU,
            lat=lat,
            lng=lng,
        )
        logger.info("code.matched", area_id=delivery.area_id, delivery_id=delivery.id)
        return

    session.add(
        DeliveryProof(
            area_id=delivery.area_id,
            delivery_id=delivery.id,
            proof_kind="delivery",
            method="code",
            storage_key=None,
            geofence_ok=False,
            low_confidence=False,
            gps_lat=lat,
            gps_lng=lng,
            created_at=now,
        )
    )
    await session.flush()
    attempts = prior + 1
    logger.info(
        "code.mismatch", area_id=delivery.area_id, delivery_id=delivery.id, attempts=attempts
    )
    if attempts >= CODE_MAX_ATTEMPTS:
        raise CodeLockedError()
    raise CodeInvalidError(attempts_left=CODE_MAX_ATTEMPTS - attempts)
