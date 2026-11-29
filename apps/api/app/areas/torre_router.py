"""/v1/admin/area/... — torre, replay, ferramentas de zona e pessoas (layout v4).

Montado dentro do `areas.admin_router` (mesmo prefixo, mesmo papel admin_area).
Toda rota usa o area_scope do token; nenhum id de outra área é alcançável (404).
Mudanças (piso, juntar, dividir, arquivar, redespachar) entram no audit_log.
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.areas import torre
from app.areas.models import Zona
from app.areas.schemas import ZonaRead
from app.audit.service import write_audit
from app.auth.dependencies import AreaScopeDep, require_role
from app.auth.principals import Actor
from app.core.exceptions import AppError, NotFoundError
from app.db.session import get_session

router = APIRouter()

SessionDep = Annotated[AsyncSession, Depends(get_session)]
AreaAdminDep = Annotated[Actor, Depends(require_role("admin_area"))]


def _ip(request: Request) -> str | None:
    return request.client.host if request.client else None


@router.get("/torre")
async def get_torre(user: AreaAdminDep, scope: AreaScopeDep, session: SessionDep) -> dict:
    """Retrato da área agora (números, mapa, precisa de você, faixa por hora)."""
    assert scope is not None
    return await torre.torre(session, scope)


@router.get("/torre/replay")
async def get_replay(
    user: AreaAdminDep,
    scope: AreaScopeDep,
    session: SessionDep,
    dia: date,
    de: Annotated[int, Query(ge=0, le=23)] = 0,
    ate: Annotated[int, Query(ge=1, le=24)] = 24,
) -> dict:
    """Quadros minuto a minuto do turno (posições dos últimos 7 dias)."""
    assert scope is not None
    return await torre.replay(session, scope, day=dia, hora_de=de, hora_ate=ate)


class DeliveryNotStuckError(AppError):
    status_code = 409
    code = "entrega_nao_parada"

    def __init__(self) -> None:
        super().__init__("A entrega já tem entregador ou não está mais aguardando.")


@router.post("/entregas/{delivery_id}/redespachar")
async def redespachar(
    delivery_id: int,
    user: AreaAdminDep,
    scope: AreaScopeDep,
    request: Request,
    session: SessionDep,
) -> dict:
    """Recomeça a cascata de ofertas de uma entrega parada em CRIADA (todos os elegíveis)."""
    from app.deliveries.models import Delivery
    from app.workers.dispatch import enqueue_dispatch

    assert scope is not None
    d = await session.get(Delivery, delivery_id)
    if d is None or d.area_id != scope:
        raise NotFoundError("Entrega não encontrada.")
    if d.state != "CRIADA" or d.courier_id is not None:
        raise DeliveryNotStuckError()
    await write_audit(
        session,
        actor_id=user.id,
        action="delivery.redispatch",
        area_id=scope,
        after={"delivery_id": d.id},
        ip=_ip(request),
    )
    await session.commit()
    ok = await enqueue_dispatch(d.id)
    return {"delivery_id": d.id, "enfileirada": ok}


# --- Zonas ------------------------------------------------------------------
@router.get("/zonas/cobertura")
async def get_cobertura(user: AreaAdminDep, scope: AreaScopeDep, session: SessionDep) -> list[dict]:
    """Entregadores ativos (total e online) por zona."""
    assert scope is not None
    cov = await torre.zona_coverage(session, scope)
    return [{"zona_id": z, **v} for z, v in sorted(cov.items())]


@router.get("/zonas/{zona_id}/precos")
async def get_precos(
    zona_id: int, user: AreaAdminDep, scope: AreaScopeDep, session: SessionDep
) -> dict:
    assert scope is not None
    return await torre.zona_precos(session, scope, zona_id)


@router.get("/zonas/{zona_id}/simular")
async def get_simular(
    zona_id: int,
    user: AreaAdminDep,
    scope: AreaScopeDep,
    session: SessionDep,
    piso_cents: Annotated[int, Query(ge=0, le=100_000)],
) -> dict:
    """Simula um piso novo para a zona, sem gravar nada."""
    assert scope is not None
    return await torre.zona_simular(session, scope, zona_id, piso_cents=piso_cents)


class JuntarBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    zona_a: int
    zona_b: int
    nome: str | None = Field(default=None, min_length=1, max_length=160)


@router.post("/zonas/juntar", response_model=ZonaRead)
async def post_juntar(
    body: JuntarBody,
    user: AreaAdminDep,
    scope: AreaScopeDep,
    request: Request,
    session: SessionDep,
) -> ZonaRead:
    assert scope is not None
    zona = await torre.zona_juntar(
        session, scope, zona_a=body.zona_a, zona_b=body.zona_b, nome=body.nome
    )
    await write_audit(
        session,
        actor_id=user.id,
        action="zona.merge",
        area_id=scope,
        before={"zonas": [body.zona_a, body.zona_b]},
        after={"zona_id": zona.id, "nome": zona.name},
        ip=_ip(request),
    )
    await session.commit()
    return ZonaRead.model_validate(zona)


class DividirBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    linha: dict
    nome_a: str = Field(default="", max_length=160)
    nome_b: str = Field(default="", max_length=160)


@router.post("/zonas/{zona_id}/dividir", response_model=list[ZonaRead])
async def post_dividir(
    zona_id: int,
    body: DividirBody,
    user: AreaAdminDep,
    scope: AreaScopeDep,
    request: Request,
    session: SessionDep,
) -> list[ZonaRead]:
    assert scope is not None
    a, b = await torre.zona_dividir(
        session, scope, zona_id, linha=body.linha, nomes=(body.nome_a.strip(), body.nome_b.strip())
    )
    await write_audit(
        session,
        actor_id=user.id,
        action="zona.split",
        area_id=scope,
        before={"zona_id": zona_id},
        after={"zonas": [a.id, b.id]},
        ip=_ip(request),
    )
    await session.commit()
    return [ZonaRead.model_validate(a), ZonaRead.model_validate(b)]


class PisoBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    piso_cents: int = Field(ge=0, le=100_000)


@router.put("/zonas/{zona_id}/piso", response_model=ZonaRead)
async def put_piso(
    zona_id: int,
    body: PisoBody,
    user: AreaAdminDep,
    scope: AreaScopeDep,
    request: Request,
    session: SessionDep,
) -> ZonaRead:
    """Grava o piso do frete da zona (0 limpa). Fica no rastro com antes e depois."""
    assert scope is not None
    zona = await session.get(Zona, zona_id)
    if zona is None or zona.area_id != scope:
        raise NotFoundError("Zona não encontrada.")
    before = zona.piso_cents
    zona.piso_cents = body.piso_cents or None
    await write_audit(
        session,
        actor_id=user.id,
        action="zona.piso.update",
        area_id=scope,
        before={"zona_id": zona.id, "piso_cents": before},
        after={"zona_id": zona.id, "piso_cents": zona.piso_cents},
        ip=_ip(request),
    )
    await session.commit()
    return ZonaRead.model_validate(zona)


class ArquivarBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    arquivada: bool = True


@router.post("/zonas/{zona_id}/arquivar", response_model=ZonaRead)
async def post_arquivar(
    zona_id: int,
    body: ArquivarBody,
    user: AreaAdminDep,
    scope: AreaScopeDep,
    request: Request,
    session: SessionDep,
) -> ZonaRead:
    """Arquiva (ou reabre) a zona: some do mapa e do despacho, fica no histórico."""
    assert scope is not None
    zona = await session.get(Zona, zona_id)
    if zona is None or zona.area_id != scope:
        raise NotFoundError("Zona não encontrada.")
    zona.archived_at = datetime.now(UTC) if body.arquivada else None
    await write_audit(
        session,
        actor_id=user.id,
        action="zona.archive" if body.arquivada else "zona.unarchive",
        area_id=scope,
        after={"zona_id": zona.id},
        ip=_ip(request),
    )
    await session.commit()
    return ZonaRead.model_validate(zona)


# --- Pessoas ----------------------------------------------------------------
@router.get("/pessoas/entregadores")
async def get_pessoas(
    user: AreaAdminDep,
    scope: AreaScopeDep,
    session: SessionDep,
    busca: Annotated[str | None, Query(max_length=80)] = None,
) -> list[dict]:
    assert scope is not None
    return await torre.pessoas_entregadores(session, scope, busca=busca)


@router.get("/pessoas/entregadores/{courier_id}/nota-semanal")
async def get_nota_semanal(
    courier_id: int, user: AreaAdminDep, scope: AreaScopeDep, session: SessionDep
) -> dict:
    assert scope is not None
    return await torre.nota_semanal(session, scope, courier_id)
