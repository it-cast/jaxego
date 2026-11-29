"""Conversa da entrega (layout v4, Loja · Entrega): recados curtos da loja ao entregador.

A loja manda frases rápidas ("Deixar na portaria", "Ligar ao chegar", "Cliente pediu troco
para R$ 100") enquanto a entrega está andando. Sempre filtrado pela loja autenticada:
entrega de outra loja responde 404, igual a uma entrega que não existe (sem IDOR).

- `GET  /v1/merchants/me/deliveries/{id}/conversa` — recados em ordem de envio.
- `POST /v1/merchants/me/deliveries/{id}/conversa` — grava um recado `{text}` (até 200
  caracteres, no máximo 20 por entrega). Só enquanto a entrega está ACEITA ou COLETADA.

O app do entregador lê os recados do lado dele (frente B); a loja só escreve aqui.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, status
from pydantic import BaseModel, Field
from sqlalchemy import ForeignKey, String, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.core.exceptions import NotFoundError, ValidationAppError
from app.db.base import Base
from app.db.mixins import BIG_ID, UTC_DATETIME, AreaScopedMixin, TimestampMixin, ensure_aware_utc
from app.db.session import get_session
from app.deliveries.dependencies import MerchantScopeDep
from app.deliveries.models import Delivery

MAX_RECADOS_POR_ENTREGA = 20
ESTADOS_COM_CONVERSA = ("ACEITA", "COLETADA")


class DeliveryNote(Base, AreaScopedMixin, TimestampMixin):
    """Um recado da loja para o entregador, preso a uma entrega."""

    __tablename__ = "delivery_notes"

    id: Mapped[int] = mapped_column(BIG_ID, primary_key=True, autoincrement=True)
    delivery_id: Mapped[int] = mapped_column(
        BIG_ID,
        ForeignKey("deliveries.id", ondelete="CASCADE", onupdate="RESTRICT"),
        nullable=False,
        index=True,
    )
    merchant_id: Mapped[int] = mapped_column(BIG_ID, nullable=False)
    # 'loja' hoje; 'entregador' quando o app passar a responder (frente B).
    author: Mapped[str] = mapped_column(String(12), nullable=False, default="loja")
    body: Mapped[str] = mapped_column(String(200), nullable=False)
    sent_at: Mapped[datetime] = mapped_column(UTC_DATETIME, nullable=False)


router = APIRouter(prefix="/merchants/me/deliveries", tags=["merchants-conversa"])
SessionDep = Annotated[AsyncSession, Depends(get_session)]


class NoteBody(BaseModel):
    text: str = Field(min_length=1, max_length=200)


class NoteOut(BaseModel):
    id: int
    author: str
    text: str
    sent_at: str


def _out(n: DeliveryNote) -> NoteOut:
    return NoteOut(
        id=n.id, author=n.author, text=n.body, sent_at=ensure_aware_utc(n.sent_at).isoformat()
    )


async def _entrega_da_loja(session: AsyncSession, scope, delivery_id: int) -> Delivery:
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
    return d


@router.get("/{delivery_id}/conversa", response_model=list[NoteOut])
async def listar_conversa(
    delivery_id: int, session: SessionDep, scope: MerchantScopeDep
) -> list[NoteOut]:
    await _entrega_da_loja(session, scope, delivery_id)
    rows = (
        await session.execute(
            select(DeliveryNote)
            .where(DeliveryNote.delivery_id == delivery_id)
            .order_by(DeliveryNote.sent_at, DeliveryNote.id)
        )
    ).scalars()
    return [_out(n) for n in rows]


@router.post("/{delivery_id}/conversa", response_model=NoteOut, status_code=status.HTTP_201_CREATED)
async def enviar_recado(
    delivery_id: int, body: NoteBody, session: SessionDep, scope: MerchantScopeDep
) -> NoteOut:
    d = await _entrega_da_loja(session, scope, delivery_id)
    if d.state not in ESTADOS_COM_CONVERSA:
        raise ValidationAppError("Só dá para mandar recado com um entregador a caminho.")
    texto = body.text.strip()
    if not texto:
        raise ValidationAppError("Escreva o recado.")
    total = (
        await session.execute(
            select(func.count(DeliveryNote.id)).where(DeliveryNote.delivery_id == delivery_id)
        )
    ).scalar_one()
    if total >= MAX_RECADOS_POR_ENTREGA:
        raise ValidationAppError("Limite de recados desta entrega atingido.")
    note = DeliveryNote(
        area_id=scope.area_id,
        delivery_id=delivery_id,
        merchant_id=scope.merchant_id,
        author="loja",
        body=texto,
        sent_at=datetime.now(UTC),
    )
    session.add(note)
    await session.commit()
    await session.refresh(note)
    return _out(note)
