"""Score do entregador — nota de 0 a 100 explicável por componente (layout v4, tela Perfil).

Calculado na hora, a partir do que o banco já guarda (sem snapshot):

- `punctuality` (Pontualidade): entregas cuja duração do aceite à entrega ficou dentro
  do prazo esperado para a distância (`expected_minutes`). Aproximação: o sistema ainda
  não grava a previsão prometida ao cliente.
- `kept_acceptance` (Aceites mantidos): aceites que não foram desfeitos com
  "desistir da corrida" (`cancelou_aceite` no log de ações). Ofertas que expiram sem
  resposta vivem só no Redis (ADR-104) e não entram enquanto o despacho não as registrar.
- `ratings` (Avaliação das lojas): média das estrelas das lojas, de 1-5 para 0-1.
- `proof_ok` (Comprovações válidas): comprovações sem `low_confidence`.

Janela de 30 dias. A variação da semana compara com a mesma conta feita 7 dias atrás.
Componente sem dado na janela vale 1,0 (neutro): quem é novo não começa punido, mas
fica no nível "em avaliação" até completar `MIN_DELIVERIES_FOR_LEVEL` entregas.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.deliveries.models import Delivery
from app.proofs.models import DeliveryProof
from app.ratings.models import CourierRating
from app.tracking.models import DeliveryLocation

WINDOW_DAYS = 30
RATING_WINDOW_DAYS = 90
MIN_DELIVERIES_FOR_LEVEL = 5

WEIGHTS: dict[str, float] = {
    "punctuality": 0.30,
    "kept_acceptance": 0.20,
    "ratings": 0.35,
    "proof_ok": 0.15,
}

LABELS: dict[str, str] = {
    "punctuality": "Pontualidade",
    "kept_acceptance": "Aceites mantidos",
    "ratings": "Avaliação das lojas",
    "proof_ok": "Comprovações válidas",
}

# (nível, nota mínima) do maior para o menor.
LEVELS: tuple[tuple[str, float], ...] = (
    ("diamante", 90.0),
    ("ouro", 80.0),
    ("prata", 70.0),
    ("bronze", 0.0),
)
LEVEL_LABELS = {
    "probation": "em avaliação",
    "bronze": "Bronze",
    "prata": "Prata",
    "ouro": "Ouro",
    "diamante": "Diamante",
}


def expected_minutes(distance_m: int | None) -> float:
    """Prazo esperado do aceite à entrega: 15 min de coleta + 4 min por km (~15 km/h)."""
    km = (distance_m or 0) / 1000
    return max(25.0, 15.0 + 4.0 * km)


def level_for(score: float, deliveries: int) -> str:
    if deliveries < MIN_DELIVERIES_FOR_LEVEL:
        return "probation"
    for name, minimum in LEVELS:
        if score >= minimum:
            return name
    return "bronze"


def next_level(score: float) -> tuple[str | None, float]:
    """Próximo nível e quanto falta (0 se já é Diamante)."""
    for name, minimum in reversed(LEVELS):
        if score < minimum:
            return name, round(minimum - score, 1)
    return None, 0.0


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


@dataclass
class WindowStats:
    deliveries: int
    on_time: int
    accepts: int
    cancels: int
    rating_avg: float | None
    rating_count: int
    proofs: int
    proofs_ok: int

    def raw(self) -> dict[str, float]:
        return {
            "punctuality": self.on_time / self.deliveries if self.deliveries else 1.0,
            "kept_acceptance": (max(0.0, 1 - self.cancels / self.accepts) if self.accepts else 1.0),
            "ratings": (self.rating_avg - 1) / 4 if self.rating_avg else 1.0,
            "proof_ok": self.proofs_ok / self.proofs if self.proofs else 1.0,
        }


async def window_stats(
    session: AsyncSession, *, courier_id: int, start: datetime, end: datetime
) -> WindowStats:
    rows = (
        await session.execute(
            select(Delivery.accepted_at, Delivery.delivered_at, Delivery.distance_m).where(
                Delivery.courier_id == courier_id,
                Delivery.delivered_at.is_not(None),
                Delivery.delivered_at >= start,
                Delivery.delivered_at < end,
            )
        )
    ).all()
    on_time = 0
    for accepted_at, delivered_at, distance_m in rows:
        a, d = _as_utc(accepted_at), _as_utc(delivered_at)
        if a and d and (d - a).total_seconds() / 60 <= expected_minutes(distance_m):
            on_time += 1

    actions = dict(
        (
            await session.execute(
                select(DeliveryLocation.action, func.count(DeliveryLocation.id))
                .where(
                    DeliveryLocation.courier_id == courier_id,
                    DeliveryLocation.action.in_(("aceitou", "cancelou_aceite")),
                    DeliveryLocation.recorded_at >= start,
                    DeliveryLocation.recorded_at < end,
                )
                .group_by(DeliveryLocation.action)
            )
        ).all()
    )

    rating_start = end - timedelta(days=RATING_WINDOW_DAYS)
    r = (
        await session.execute(
            select(func.avg(CourierRating.stars), func.count(CourierRating.id)).where(
                CourierRating.courier_id == courier_id,
                CourierRating.created_at >= rating_start,
                CourierRating.created_at < end,
            )
        )
    ).first()

    p = (
        await session.execute(
            select(
                func.count(DeliveryProof.id),
                func.sum(case((DeliveryProof.low_confidence.is_(True), 1), else_=0)),
            )
            .join(Delivery, Delivery.id == DeliveryProof.delivery_id)
            .where(
                Delivery.courier_id == courier_id,
                DeliveryProof.proof_kind == "delivery",
                DeliveryProof.created_at >= start,
                DeliveryProof.created_at < end,
            )
        )
    ).first()
    proofs = int(p[0] or 0) if p else 0
    low = int(p[1] or 0) if p else 0

    return WindowStats(
        deliveries=len(rows),
        on_time=on_time,
        accepts=int(actions.get("aceitou", 0)),
        cancels=int(actions.get("cancelou_aceite", 0)),
        rating_avg=float(r[0]) if r and r[0] is not None else None,
        rating_count=int(r[1] or 0) if r else 0,
        proofs=proofs,
        proofs_ok=proofs - low,
    )


def _score(raw: dict[str, float]) -> float:
    return round(sum(WEIGHTS[k] * raw[k] for k in WEIGHTS) * 100, 1)


def _changes_text(now: WindowStats, week: WindowStats, deltas: dict[str, float]) -> str | None:
    """Frase curta do que mais mexeu na nota na semana (tela Perfil, v4)."""
    parts: list[str] = []
    ordered = sorted(deltas.items(), key=lambda kv: abs(kv[1]), reverse=True)
    for key, delta in ordered[:2]:
        if abs(delta) < 0.05:
            continue
        sinal = f"{delta:+.1f}".replace(".", ",")
        if key == "punctuality":
            parts.append(f"{week.on_time} entregas no prazo na semana: {sinal}")
        elif key == "kept_acceptance":
            plural = "s" if week.cancels != 1 else ""
            parts.append(f"{week.cancels} desistência{plural} depois de aceitar: {sinal}")
        elif key == "ratings":
            parts.append(f"avaliação das lojas: {sinal}")
        elif key == "proof_ok":
            invalid = week.proofs - week.proofs_ok
            nome = "comprovações" if invalid != 1 else "comprovação"
            parts.append(f"{invalid} {nome} com GPS fora do destino: {sinal}")
    if not parts:
        return None
    texto = ". ".join(parts)
    return texto[0].upper() + texto[1:] + "."


async def compute_score(
    session: AsyncSession, *, courier_id: int, now: datetime | None = None
) -> dict:
    """Nota atual, nível, componentes e variação da semana."""
    now = now or datetime.now(UTC)
    window = timedelta(days=WINDOW_DAYS)
    current = await window_stats(session, courier_id=courier_id, start=now - window, end=now)
    week_ago = now - timedelta(days=7)
    previous = await window_stats(
        session, courier_id=courier_id, start=week_ago - window, end=week_ago
    )
    last_week = await window_stats(session, courier_id=courier_id, start=week_ago, end=now)

    raw_now = current.raw()
    raw_prev = previous.raw()
    score = _score(raw_now)
    prev_score = _score(raw_prev)
    deltas = {k: round(WEIGHTS[k] * (raw_now[k] - raw_prev[k]) * 100, 1) for k in WEIGHTS}
    level = level_for(score, current.deliveries)
    nxt, missing = next_level(score)

    return {
        "score": score,
        "level": level,
        "level_label": LEVEL_LABELS[level],
        "week_delta": round(score - prev_score, 1),
        "next_level": nxt,
        "next_level_label": LEVEL_LABELS[nxt] if nxt else None,
        "points_to_next": missing,
        "deliveries_in_window": current.deliveries,
        "components": [
            {
                "component": k,
                "label": LABELS[k],
                "raw": round(raw_now[k], 4),
                "weight": WEIGHTS[k],
                "contribution": round(WEIGHTS[k] * raw_now[k] * 100, 1),
                "value": round(raw_now[k] * 100),
                "week_delta": deltas[k],
            }
            for k in WEIGHTS
        ],
        "changes_text": _changes_text(current, last_week, deltas),
        # Compatibilidade com o app antigo e com as telas que só mostram estrelas.
        "avg_stars": round(current.rating_avg, 1) if current.rating_avg else 0.0,
        "total_ratings": current.rating_count,
    }
