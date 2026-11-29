# Frente C — Admin da área e plataforma (layout v4)

Migration: `0054_layout_v4_area_plataforma` (down_revision = 0051). Reversível, sem backfill.
- `zonas.piso_cents`, `zonas.archived_at`
- `payment_disputes.stage` (aberta, ouvindo, decidida, recurso)
- `areas.launch_status` (live | preparing, padrão live), `areas.launched_at`

## Telas feitas
- Area-Torre: `/admin/torre` (substitui o painel `inicio`, que redireciona). Mapa ao vivo, "precisa de você", replay do turno (7 dias, courier_locations), pedidos por entregador online hora a hora.
- Area-Zonas: `/admin/zonas` (pisos, cobertura, simulação, juntar, dividir, arquivar). O desenho de polígonos continua em `/admin/zonas/editar`.
- Area-Pessoas: `/admin/pessoas` (nota semanal de 12 semanas, suspender com motivo e prazo de recurso, quadro de disputas arrastável).
- Area-KYC: fila com J/K e visualizador com ampliar/girar, na tela de revisão da equipe (`/equipe/entregadores/:id`), pois quem revisa é a equipe (CORRECAO-255).
- Rede-Areas: `/plataforma/rede` (assistente de nova área em 5 passos, mapa, tabela com saúde e repasse editável, cartões de planos, disputas e Menu Certo).
- Barra de comando: atalhos extras pelos wrappers `admin-shell` e `plataforma-shell`.

## "Novo" feitos
Mapa ao vivo; "precisa de você"; replay do turno; pedidos por hora; J/K no KYC; ampliar/girar; piso por zona e simular cobertura; dividir e juntar zonas; arquivar zona; nota semanal 12 semanas; suspender com motivo e prazo de recurso; disputas em quadro (arrastar com HTML5 drag, o CDK não está instalado); rede de áreas com saúde; assistente de 5 passos; abrir área (mínimo de 5 entregadores ativos); status do Menu Certo (lido de webhooks).

## Fora
- Leitura automática de documento (OCR) no KYC: não existe OCR no sistema.
- Sino de avisos próprio: não foi tocado o jx-app-shell, vale o que ele já oferece.
- Passos 1 a 4 do assistente são feitos nas telas que já existem (criar área, zonas, admins, repasse); a rede só mostra o estado e libera o passo 5.

## Verificação
- `cd apps/web && npx ng build web`: passou (avisos de orçamento antigos, fora do escopo).
- `npx eslint` nos arquivos tocados: limpo. `ng lint web` completo tem erros antigos em arquivos de outras frentes.
- `cd apps/api && INNGEST_DEV=1 ENVIRONMENT=test uv run pytest -m "not mysql" tests/areas/test_torre_v4.py`: 9 passaram. (Sem `INNGEST_DEV=1` a fixture falha por falta da chave do Inngest.)
- Nos módulos tocados, as falhas restantes (test_config_audit, couriers, neighborhoods, um teste de TOTP da plataforma) já falham em 046dffd.
- Karma não foi rodado (sem Chrome).
- `alembic heads`: 0054.
