"""Rede de áreas (layout v4, frente C): situação, saúde e passos da área em preparação.

Leitura cross-area da plataforma → auditada. Consultas agrupadas por área (sem N+1);
a cobertura por zona usa uma query por área, limitada ao número de áreas da rede.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.areas.models import Area
from app.audit.service import write_audit
from app.core.exceptions import AppError, NotFoundError
from app.couriers.models import Courier
from app.deliveries.models import Delivery
from app.merchants.models import Merchant

MIN_COURIERS_TO_OPEN = 5


class AreaNotReadyError(AppError):
    status_code = 409
    code = "area_nao_pronta"

    def __init__(self, ativos: int) -> None:
        super().__init__(
            f"A área precisa de {MIN_COURIERS_TO_OPEN} entregadores ativos "
            f"para abrir; tem {ativos}."
        )


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def _plural(n: int, um: str, varios: str) -> str:
    return f"{n} {um if n == 1 else varios}"


async def rede_areas(
    session: AsyncSession, *, actor_id: int, now: datetime | None = None
) -> list[dict]:
    from app.areas.models import AreaAdmin, Zona
    from app.areas.torre import DISPUTE_SLA, zona_coverage
    from app.couriers.models import CourierDocument
    from app.neighborhoods.models import Neighborhood
    from app.payments_direct.models import PaymentDispute
    from app.suspensions.models import AreaRevenueShare
    from app.webhooks.models import WebhookDelivery

    await write_audit(
        session,
        actor_id=actor_id,
        action="platform.rede_areas",
        area_id=None,
        cross_area_bypass=True,
    )
    now = now or datetime.now(UTC)
    d30 = now - timedelta(days=30)

    areas = list(
        (
            await session.execute(select(Area).where(Area.deleted_at.is_(None)).order_by(Area.id))
        ).scalars()
    )

    async def grouped(stmt) -> dict[int, int]:
        return {int(k): int(v or 0) for k, v in (await session.execute(stmt)).all()}

    couriers_active = await grouped(
        select(Courier.area_id, func.count(Courier.id))
        .where(Courier.status == "active", Courier.deleted_at.is_(None))
        .group_by(Courier.area_id)
    )
    merchants = await grouped(
        select(Merchant.area_id, func.count(Merchant.id)).group_by(Merchant.area_id)
    )
    deliveries_30 = await grouped(
        select(Delivery.area_id, func.count(Delivery.id))
        .where(Delivery.created_at >= d30)
        .group_by(Delivery.area_id)
    )
    bairros = await grouped(
        select(Neighborhood.area_id, func.count(Neighborhood.id)).group_by(Neighborhood.area_id)
    )
    kyc_fila = await grouped(
        select(CourierDocument.area_id, func.count(func.distinct(CourierDocument.courier_id)))
        .where(
            CourierDocument.status == "pending",
            CourierDocument.submitted_at <= now - timedelta(hours=24),
        )
        .group_by(CourierDocument.area_id)
    )
    zonas_all = list(
        (
            await session.execute(select(Zona).where(Zona.archived_at.is_(None)).order_by(Zona.id))
        ).scalars()
    )

    vencidas: dict[int, int] = {}
    for aid, opened in (
        await session.execute(
            select(PaymentDispute.area_id, PaymentDispute.opened_at).where(
                PaymentDispute.status == "open"
            )
        )
    ).all():
        if _aware(opened) + DISPUTE_SLA < now:
            vencidas[aid] = vencidas.get(aid, 0) + 1

    admins: dict[int, list] = {}
    for adm in (await session.execute(select(AreaAdmin).order_by(AreaAdmin.id))).scalars():
        admins.setdefault(adm.area_id, []).append(adm)

    repasse: dict[int, float] = {}
    for rs in (
        await session.execute(select(AreaRevenueShare).order_by(AreaRevenueShare.effective_from))
    ).scalars():
        repasse[rs.area_id] = float(rs.share_pct)  # a mais recente sobrescreve

    webhook_falha: dict[int, datetime] = {}
    webhook_ok: dict[int, int] = {}
    for aid, st, at in (
        await session.execute(
            select(
                WebhookDelivery.area_id, WebhookDelivery.status, WebhookDelivery.created_at
            ).where(WebhookDelivery.created_at >= d30)
        )
    ).all():
        at = _aware(at)
        if st == "failed":
            if aid not in webhook_falha or at > webhook_falha[aid]:
                webhook_falha[aid] = at
        elif st == "delivered":
            webhook_ok[aid] = webhook_ok.get(aid, 0) + 1

    out = []
    for a in areas:
        zonas = [z for z in zonas_all if z.area_id == a.id]
        cov = await zona_coverage(session, a.id) if zonas else {}
        sem_cobertura = [z.name for z in zonas if cov.get(z.id, {}).get("total", 0) == 0]
        adm = (admins.get(a.id) or [None])[0]
        ativos = couriers_active.get(a.id, 0)
        tem_limite = any(z.boundary for z in zonas)

        passos = [
            {
                "chave": "limite",
                "titulo": "Cidade e limite",
                "feito": tem_limite,
                "detalhe": "polígono desenhado" if tem_limite else "desenhe a primeira zona",
            },
            {
                "chave": "zonas",
                "titulo": "Zonas e bairros",
                "feito": bool(zonas) and bairros.get(a.id, 0) > 0,
                "detalhe": f"{_plural(len(zonas), 'zona', 'zonas')}, "
                f"{_plural(bairros.get(a.id, 0), 'bairro', 'bairros')} no catálogo",
            },
            {
                "chave": "admin",
                "titulo": "Administrador da área",
                "feito": adm is not None and adm.last_login_at is not None,
                "detalhe": (
                    "sem administrador"
                    if adm is None
                    else (
                        "convite enviado, aguardando"
                        if adm.last_login_at is None
                        else f"{adm.name} já entrou"
                    )
                ),
            },
            {
                "chave": "pisos",
                "titulo": "Pisos e repasse",
                "feito": a.id in repasse and any(z.piso_cents for z in zonas),
                "detalhe": f"repasse de {repasse.get(a.id, 20.0):.0f}%",
            },
            {
                "chave": "abrir",
                "titulo": "Abrir cadastros",
                "feito": a.launch_status == "live",
                "detalhe": "área no ar"
                if a.launch_status == "live"
                else f"{ativos} de {MIN_COURIERS_TO_OPEN} entregadores ativos",
            },
        ]
        saude = []
        if sem_cobertura:
            saude.append(_plural(len(sem_cobertura), "zona sem cobertura", "zonas sem cobertura"))
        if vencidas.get(a.id):
            saude.append(_plural(vencidas[a.id], "disputa fora do prazo", "disputas fora do prazo"))
        if kyc_fila.get(a.id):
            saude.append(
                _plural(
                    kyc_fila[a.id],
                    "cadastro esperando há mais de 24 h",
                    "cadastros esperando há mais de 24 h",
                )
            )

        centro = None
        for z in zonas:
            try:
                ring = z.boundary["coordinates"][0]  # type: ignore[index]
                centro = [sum(p[1] for p in ring) / len(ring), sum(p[0] for p in ring) / len(ring)]
                break
            except (KeyError, TypeError, IndexError, ZeroDivisionError):
                continue

        out.append(
            {
                "area_id": a.id,
                "codename": a.codename,
                "name": a.name,
                "launch_status": a.launch_status,
                "launched_at": _aware(a.launched_at).isoformat() if a.launched_at else None,
                "admin_nome": adm.name if adm else None,
                "admin_convite_pendente": adm is not None and adm.last_login_at is None,
                "lojas": merchants.get(a.id, 0),
                "entregadores": ativos,
                "entregas_30d": deliveries_30.get(a.id, 0),
                "repasse_pct": repasse.get(a.id),
                "saude": saude,
                "zonas_sem_cobertura": sem_cobertura,
                "passos": passos,
                "passo_atual": next(
                    (i + 1 for i, p in enumerate(passos) if not p["feito"]), len(passos)
                ),
                "centro": centro,
                "webhook_ultima_falha": webhook_falha[a.id].isoformat()
                if a.id in webhook_falha
                else None,
                "webhook_entregues_30d": webhook_ok.get(a.id, 0),
            }
        )
    return out


async def abrir_area(session: AsyncSession, *, area_id: int, actor_id: int) -> Area:
    """Passo 5: a área em preparação vai ao ar (exige o mínimo de entregadores ativos)."""
    area = await session.get(Area, area_id)
    if area is None or area.deleted_at is not None:
        raise NotFoundError("Área não encontrada.")
    if area.launch_status == "live":
        return area
    ativos = (
        await session.execute(
            select(func.count(Courier.id)).where(
                Courier.area_id == area_id, Courier.status == "active", Courier.deleted_at.is_(None)
            )
        )
    ).scalar() or 0
    if ativos < MIN_COURIERS_TO_OPEN:
        raise AreaNotReadyError(int(ativos))
    area.launch_status = "live"
    area.launched_at = datetime.now(UTC)
    await write_audit(
        session,
        actor_id=actor_id,
        action="area.launch",
        area_id=area_id,
        before={"launch_status": "preparing"},
        after={"launch_status": "live"},
        cross_area_bypass=True,
    )
    await session.flush()
    return area
