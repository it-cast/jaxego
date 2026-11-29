"""Suspension / appeal / dispute API schemas (REQ-044/045 / D-04/D-05/D-08).

Inputs are bound by Pydantic (TH-06): `subject_type` is a Literal enum, `reason` is
required and length-bounded, `decision` is a Literal. No free SQL is ever built from
these values.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class SuspensionCreateBody(BaseModel):
    """Open a suspension for a courier/merchant (reason mandatory — D-04)."""

    subject_type: Literal["courier", "merchant"]
    subject_id: int
    reason: str = Field(..., min_length=3, max_length=500)
    # Layout v4: prazo do recurso escolhido pelo admin (horas). Padrão 72 h (D-05).
    prazo_recurso_h: int = Field(default=72, ge=24, le=168)


class AppealRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    subject_type: str
    subject_id: int
    reason: str
    opened_at: datetime
    sla_due_at: datetime
    decision: str | None
    decided_at: datetime | None
    reverted_at: datetime | None


class AppealDecisionBody(BaseModel):
    """Record the admin's appeal decision (upheld keeps it; overturned lifts it)."""

    decision: Literal["upheld", "overturned"]


class DisputeDecisionBody(BaseModel):
    """Register an administrative dispute decision (NO financial effect — Phase 15)."""

    outcome: Literal["procedente", "improcedente"]
    note: str | None = Field(default=None, max_length=500)


class DisputeRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    delivery_id: int
    courier_id: int
    status: str
    reason: str | None
    opened_at: datetime
    stage: str = "aberta"


DisputeStage = Literal["aberta", "ouvindo", "decidida", "recurso"]


class DisputeStageBody(BaseModel):
    """Move a disputa no quadro do admin (layout v4). `decidida` só pela decisão."""

    stage: Literal["aberta", "ouvindo", "recurso"]


class DisputeCard(BaseModel):
    """Cartão do quadro de disputas: partes, prazo e decisão (sem PII)."""

    id: int
    delivery_id: int
    courier_id: int
    courier_nome: str
    loja_nome: str
    stage: str
    status: str
    reason: str | None
    decision: str | None
    opened_at: datetime
    vence_em: datetime
