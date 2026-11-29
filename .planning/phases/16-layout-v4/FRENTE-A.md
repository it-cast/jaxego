# Frente A — Loja web (layout v4)

## Telas feitas
- Balcão (régua do turno, mapa, ponto de virada, chamar em uma linha), Financeiro (resumo, frete médio por bairro, CSV).
- Chamar entregador (uma tela só: mapa A→B, quem atende agora, comprovação foto/código, agendar, várias paradas, repetir a última).
- Entrega em detalhe (a linha, mapa com ETA e posição, entregador, conversa, comprovação, valores, avaliação, Pix pendente).
- Entrar (tipo de conta, "continuar conectado", regra de bloqueio, último acesso, painel com a linha) e Cadastro (campos novos).
- Barra de comando: endereço, nº de entrega, nome de tela e "Repetir a última entrega".

## "Novo" feitos
Chamar em uma linha; régua do turno; ponto de virada e projeção; frete médio por bairro; CSV; agendar e várias paradas; quem atende agora; proof_method no chamar; detalhe com código, ETA e posição (tolera ausência, depende do contrato D); conversa da loja com o entregador; campos novos do cadastro (razão social, responsável, WhatsApp, volume, como conheceu, recado de coleta, termos 2026-11 — fecha TD-V4-01 lado loja); último acesso (aviso no shell com o login anterior vindo da API, e no login por e-mail guardado no navegador).

## Fora, e por quê
- "Abrir disputa" pela loja: hoje a disputa só nasce do entregador (payments_direct, fora do meu escopo).
- Importar do Menu Certo no Chamar: sem integração de leitura de pedidos.
- Razão social preenchida automaticamente pela Receita: não há endpoint público de consulta; campo manual.
- Origem "Um entregador": o backend só aceita a lista fechada (usei "Outra loja").
- Entregador ver os recados da conversa: lado do app (frente B); a API da loja grava e lista.
- Pino arrastável no mapa do cadastro: segue o GPS/CEP atual.

## Migration
0052 `delivery_notes` (down_revision 0051), reversível. Endpoints: `/v1/merchants/me/deliveries/{id}/conversa` (GET/POST), `/linha`, `/rota`, turno, financeiro (resumo e CSV).

## Verificação
- `npm run build:web` e `npm run build:app`: ok (só avisos antigos).
- `INNGEST_DEV=1 uv run pytest -m "not mysql" tests/merchants/test_insights.py`: passa (conversa, linha, isolamento por loja, limites).
- `npm run lint:web`: continua com erros antigos em arquivos já existentes (a11y de clique, `!=`, `any`); não zerei.
- Falhas antigas em tests/merchants (planos seed e signup pagamento) não vêm desta frente.
- Karma não rodado (sem Chrome).
