"""Posição ao vivo e previsão de chegada de uma entrega (layout v4, frente D).

Usado pelo detalhe da loja (`GET /v1/deliveries/{id}`) e pelo rastreio público. A
posição é a última conhecida do entregador desde o aceite (`ultima_posicao_na_entrega`),
só enquanto a entrega anda (ACEITA/COLETADA). A previsão é a estimativa haversine ×1.4
(`estimate_route`), sem chamada externa por requisição: o rastreio é consultado a cada
poucos segundos e não pode depender do OSRM.

- ACEITA: posição → coleta → destino.
- COLETADA: posição → destino.
- Sem posição ou sem coordenada do destino: `None` (a tela mostra só a linha de etapas).
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from app.deliveries.models import Delivery
from app.integrations.routing_stub import estimate_route
from app.tracking.trail import Posicao, ultima_posicao_na_entrega

MOVING_STATES = frozenset({"ACEITA", "COLETADA"})


@dataclass(frozen=True)
class AoVivo:
    posicao: Posicao | None
    eta_minutes: int | None


def _minutos(segundos: int) -> int:
    return max(1, math.ceil(segundos / 60))


def eta_minutes(delivery: Delivery, posicao: Posicao | None) -> int | None:
    """Minutos até o destino a partir da posição (None se faltar dado)."""
    if posicao is None or delivery.state not in MOVING_STATES:
        return None
    if delivery.dropoff_lat is None or delivery.dropoff_lng is None:
        return None
    destino = (delivery.dropoff_lat, delivery.dropoff_lng)
    origem = (posicao.lat, posicao.lng)
    if delivery.state == "COLETADA":
        return _minutos(estimate_route(origem, destino, degraded=True).duration_s)
    if delivery.pickup_lat is None or delivery.pickup_lng is None:
        return None
    coleta = (delivery.pickup_lat, delivery.pickup_lng)
    total = (
        estimate_route(origem, coleta, degraded=True).duration_s
        + estimate_route(coleta, destino, degraded=True).duration_s
    )
    return _minutos(total)


async def ao_vivo(session: AsyncSession, *, delivery: Delivery) -> AoVivo:
    """Posição + ETA. Fora de ACEITA/COLETADA não há posição (a corrida não anda)."""
    if delivery.state not in MOVING_STATES:
        return AoVivo(posicao=None, eta_minutes=None)
    posicao = await ultima_posicao_na_entrega(session, delivery=delivery)
    return AoVivo(posicao=posicao, eta_minutes=eta_minutes(delivery, posicao))


__all__ = ["MOVING_STATES", "AoVivo", "ao_vivo", "eta_minutes"]
