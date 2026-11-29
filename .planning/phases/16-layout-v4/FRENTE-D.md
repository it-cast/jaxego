# Frente D — Entregas + rastreio público (layout v4)

## Feito
- Migration `0055_entrega_codigo_recado` (down_revision 0051, reversível): `deliveries.confirmation_code` (4 dígitos, gerado na criação; entregas em andamento recebem um no upgrade), `recipient_note`, `recipient_note_at`. `proof_method` ganha `code` e `photo_or_code` (coluna já era String(16), sem DDL).
- `POST /v1/deliveries` aceita `proof_method` opcional (default `photo`).
- `GET /v1/deliveries/{id}` (loja): `confirmation_code`, `proof_method`, `eta_minutes`, `courier_position {lat,lng,updated_at}` (só ACEITA/COLETADA).
- Entregador: entrega traz `confirmation_required` (true quando `proof_method == code`) e `recipient_note`. O código nunca vai ao entregador.
- `POST /v1/courier/deliveries/{id}/confirm-code` `{code}`: 200 igual à foto (ProofResponse, entrega vai a FINALIZADA via `transition()`); 422 `detail=codigo_invalido` (com `attempts_left`); 5 erradas -> 429 `codigo_bloqueado`; outro entregador -> 404; fora de COLETADA -> 409 `codigo_indisponivel`. Contador commitado mesmo no erro. Em `proof_method=code` a foto é recusada.
- Rastreio público `/r/:token`: código (só COLETADA), posição ao vivo aproximada, ETA, veículo (tolera ausência), `POST /v1/public/tracking/{token}/note` `{kind: vou_descer|deixar_portaria}` (10/min por IP, só ACEITA/COLETADA). PII do serializer público (RN-013) e anti-enumeração mantidos.
- Front: `public-tracking` refeito seguindo Rastreio.html (mapa, ETA, código, veículo, "Avise o entregador", estado sem sinal); live-map ajustado.
- Push ao entregador quando chega recado (`notifications/courier_push.py`).

## Desvios
- Em `code` a foto é recusada; `photo_or_code` aceita as duas.
- Estado "trocar forma de pagamento" de Padroes.html não coube nesta frente (pertence à loja/pagamentos): fora.

## Verificação
- `INNGEST_DEV=1 uv run pytest -m "not mysql" tests/proofs/test_confirm_code.py tests/tracking/test_public_v4.py`: 18 passam.
- Regressão: tests/proofs, tracking, deliveries, dispatch, couriers: 43 falhas ANTES e DEPOIS (idênticas, pré-existentes no HEAD; schema SQLite dos testes está defasado). Sem `INNGEST_DEV=1` a suíte nem sobe (SigningKeyMissingError, do ambiente).
- ruff nos arquivos novos: limpo. `npm run build:web`: ok. `npm run lint:web`: sem erros nos arquivos da frente (há erros pré-existentes em admin/equipe, de outras frentes). Karma não rodado (sem Chrome).
