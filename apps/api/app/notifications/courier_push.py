"""Push ao entregador quando o destinatário manda um recado pelo rastreio (layout v4).

Mesmo padrão do push de oferta (`workers.dispatch.send_push_task`): payload só com
`delivery_id` + deep link + título, sem PII (LOW-5). A inscrição de push do entregador
ainda não é ligada (o adapter recebe `subscription={}`), então isto é best-effort: o
recado já está gravado em `deliveries.recipient_note` e o app mostra ao recarregar.
"""

from __future__ import annotations

import structlog

from app.integrations.base import PushMessage
from app.integrations.factory import get_push_adapter

logger = structlog.get_logger("notifications.courier_push")

_TITULOS = {
    "vou_descer": "O cliente vai descer",
    "deixar_portaria": "Deixar na portaria",
}


async def push_recipient_note(*, delivery_id: int, courier_id: int, kind: str) -> bool:
    adapter = get_push_adapter()
    ok = await adapter.send(
        PushMessage(
            subscription={},
            delivery_id=delivery_id,
            deep_link="/entregador/entrega-ativa",
            title=_TITULOS.get(kind, "Recado do cliente"),
        )
    )
    logger.info("courier_push.note", delivery_id=delivery_id, courier_id=courier_id, ok=ok)
    return ok
