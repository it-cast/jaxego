"""Public tracking serializer — PII minimisation BY STATE (RN-013 / RN-022 / TH-3).

The public tracker has NO auth (token-only), so the payload must carry the MINIMUM:
state, timeline, ETA, and an APPROXIMATE courier position. The rules are structural,
not a forgettable filter:

- **Dropoff address (RN-013):** full address ONLY after COLETADA (COLETADA/ENTREGUE/
  FINALIZADA); before that, neighbourhood id only.
- **Courier PII (TH-3):** NEVER name/phone/CPF in the public payload. Until pickup
  only the vehicle type; from COLETADA (layout v4) also the vehicle colour/model/plate,
  so the recipient recognises the bike at the door. Never the person.
- **Confirmation code (layout v4):** only while COLETADA — it is the secret the
  recipient tells the courier; the link holder IS the recipient.
- **Recipient phone (RN-022):** phones are reachable to the parties ONLY in the
  ACEITA→FINALIZADA window; the PUBLIC payload never emits the recipient phone at all
  (a public link is not a party). `phone_window_open(state)` is the predicate the
  authenticated store/courier surfaces use (tested here for RN-022).
- **Position:** the last sample, exposed only while ACEITA/COLETADA (the moving
  window); FINALIZADA/terminal → no position. Approximate (rounded) — never precise
  lat/long in text (trust-safety).

The serializer returns a plain dict whose KEYS are asserted by the PII test — adding
a forbidden key (recipient_phone, courier_name, …) breaks the test.
"""

from __future__ import annotations

# Dropoff full address is revealed once the courier has collected (RN-013).
_ADDRESS_REVEALED_STATES = frozenset({"COLETADA", "ENTREGUE", "FINALIZADA"})
# The moving window where a courier position makes sense.
_POSITION_STATES = frozenset({"ACEITA", "COLETADA"})
# RN-022: phones reachable to the PARTIES only in this window (not the public link).
_PHONE_WINDOW_STATES = frozenset({"ACEITA", "COLETADA", "ENTREGUE"})

# Layout v4: o código do cliente e os detalhes do veículo (cor/modelo/placa) aparecem
# quando o entregador já coletou e vai para a porta — antes disso só o tipo do veículo.
_CODE_STATES = frozenset({"COLETADA"})
_VEHICLE_DETAIL_STATES = frozenset({"COLETADA", "ENTREGUE"})
# "Avise o entregador" só faz sentido enquanto a corrida anda.
NOTE_STATES = frozenset({"ACEITA", "COLETADA"})
# O cliente paga ao entregador nestes modos de recebimento (o valor vira "você paga R$ x").
_PAY_ON_DELIVERY = frozenset({"dinheiro", "maquina_loja"})

# Position is rounded to ~110 m (3 decimals) — approximate, never precise (trust-safety).
_POSITION_PRECISION = 3


def phone_window_open(state: str) -> bool:
    """True if telefones are reachable to the parties in this state (RN-022).

    Window = ACEITA→FINALIZADA (the active delivery). FINALIZADA itself closes the
    window (the run is done). Used by the authenticated store/courier surfaces; the
    PUBLIC payload never emits a phone regardless.
    """
    return state in _PHONE_WINDOW_STATES


def serialize_public(
    *,
    state: str,
    timeline: list[dict[str, object]],
    eta_seconds: int | None,
    dropoff_neighborhood_id: int,
    dropoff_address: str | None,
    dropoff_number: str | None,
    dropoff_complement: str | None,
    courier_vehicle_type: str | None,
    last_lat: float | None,
    last_lng: float | None,
    eta_minutes: int | None = None,
    position_updated_at: str | None = None,
    confirmation_code: str | None = None,
    courier_vehicle_color: str | None = None,
    courier_vehicle_model: str | None = None,
    courier_vehicle_plate: str | None = None,
    merchant_trade_name: str | None = None,
    recipient_note: str | None = None,
    receipt_method: str | None = None,
    amount_due_cents: int | None = None,
    proof_method: str | None = None,
    store_lat: float | None = None,
    store_lng: float | None = None,
    dropoff_lat: float | None = None,
    dropoff_lng: float | None = None,
) -> dict[str, object]:
    """Minimised public tracking payload (RN-013 / RN-022 / TH-3)."""
    if eta_minutes is not None and eta_seconds is None:
        eta_seconds = eta_minutes * 60
    out: dict[str, object] = {
        "state": state,
        "timeline": timeline,
        "eta_seconds": eta_seconds,
        "eta_minutes": eta_minutes if state in _POSITION_STATES else None,
        # A loja é um negócio, não um dado pessoal: o cliente reconhece de quem é o pedido.
        "merchant_name": merchant_trade_name,
        # Só o portador do link (o destinatário) e só com o pacote a caminho (layout v4).
        "confirmation_code": confirmation_code if state in _CODE_STATES else None,
        "proof_method": proof_method,
        "note": recipient_note if state in NOTE_STATES else None,
        "can_send_note": state in NOTE_STATES,
    }
    if receipt_method in _PAY_ON_DELIVERY and amount_due_cents:
        out["payment"] = {"receipt_method": receipt_method, "amount_cents": amount_due_cents}
    elif receipt_method:
        out["payment"] = {"receipt_method": receipt_method, "amount_cents": None}
    else:
        out["payment"] = None

    # RN-013: full dropoff address only after pickup; else neighbourhood only.
    if state in _ADDRESS_REVEALED_STATES:
        out["dropoff"] = {
            "address": dropoff_address,
            "number": dropoff_number,
            "complement": dropoff_complement,
            "neighborhood_id": dropoff_neighborhood_id,
        }
    else:
        out["dropoff"] = {"neighborhood_id": dropoff_neighborhood_id}

    # Courier is anonymous publicly — vehicle type at most (TH-3). No name/phone/cpf.
    if courier_vehicle_type:
        courier: dict[str, object] = {"vehicle_type": courier_vehicle_type}
        if state in _VEHICLE_DETAIL_STATES:
            # Só as chaves que existem: o cliente reconhece "moto vermelha, placa X" na porta.
            for key, value in (
                ("vehicle_color", courier_vehicle_color),
                ("vehicle_model", courier_vehicle_model),
                ("vehicle_plate", courier_vehicle_plate),
            ):
                if value:
                    courier[key] = value
        out["courier"] = courier
    else:
        out["courier"] = None

    # Approximate position only while moving (ACEITA/COLETADA).
    if state in _POSITION_STATES and last_lat is not None and last_lng is not None:
        out["courier_position"] = {
            "lat": round(last_lat, _POSITION_PRECISION),
            "lng": round(last_lng, _POSITION_PRECISION),
            "updated_at": position_updated_at,
        }
    else:
        out["courier_position"] = None

    # Pinos do mapa (layout v4): a loja (endereço comercial) enquanto a corrida anda;
    # o destino só depois da coleta (mesma regra do endereço, RN-013) e arredondado.
    moving = state in _POSITION_STATES
    out["store_position"] = (
        {"lat": round(store_lat, _POSITION_PRECISION), "lng": round(store_lng, _POSITION_PRECISION)}
        if moving and store_lat is not None and store_lng is not None
        else None
    )
    out["destination_position"] = (
        {"lat": round(dropoff_lat, _POSITION_PRECISION), "lng": round(dropoff_lng, _POSITION_PRECISION)}
        if state == "COLETADA" and dropoff_lat is not None and dropoff_lng is not None
        else None
    )

    return out
