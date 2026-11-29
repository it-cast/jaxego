# Frente B: app do entregador (layout v4)

Branch do worktree `worktree-agent-a1add69bb9fa706c4`. Wireframes: `docs/identidade-visual/wireframes/v4/E-*.html`.
Tab bar continua reta (pedido do Roger, 17/11), com Rua, Corridas, Ganhos, Perfil.

## Telas feitas (18 de 18)
Rua, Oferta, Oferta sem resposta, Corridas, Ganhos (aba nova), Corrida ativa (mapa em cima, folha embaixo),
Comprovar, Concluída, Meus preços, Perfil, Documentos e conta, Entrar, Trocar a senha,
Cadastro 1 a 4 (Dados, Veículo, Receber, Fotos) e Em análise.

## "Novo" feitos
- Onde tem pedido agora (demanda por zona), meta do dia, pausar 15 min (volta online sozinho), ganho por hora online.
- Oferta: valor por km, distância até a coleta, "encaixa na sua rota", som e vibração forte, leitura do valor em voz (Web Speech API).
- Corrida ativa: deslize para confirmar coleta e chegada, Ajuda (190, 192, contato de emergência com localização; registrada no servidor).
- Recebi em dinheiro (Comprovar usa `payment-confirmation`), avaliação da coleta (1 a 5 + motivos).
- Gráfico da semana e melhor horário, simulador de preços (posição na ordem de preço), score por componente com "o que mexeu".
- Modo sol (contraste alto), aviso de CNH vencendo (Perfil e Documentos), contato de emergência, cor e modelo do veículo.
- Cadastro: como conheceu, aceite dos termos versão 2026-11 (o servidor grava versão e data), avisos por WhatsApp, foto conferida na hora (brilho e nitidez, no aparelho).
- Entrar: conta lembrada neste aparelho com "último acesso". Antes a senha ficava na sessão; agora só nome, e-mail e hora.
- Esqueci: código de 6 dígitos com "Colar código" e reenvio em 60 s, medidor de tamanho da senha.
- Em análise: linha do andamento por documento e "Adiante enquanto espera" (zonas e preços).
- Comprovação por código (4 dígitos) e `recipient_note` da corrida: consome o contrato da frente D
  (`POST /v1/courier/deliveries/{id}/confirm-code`; `proof_method` 'photo' | 'code' | 'photo_or_code'). Tolerante a campo ausente.
  Observação: `recipient_note` está tipado em `CourierDelivery`; a exibição dele na corrida ativa depende de a frente D mandá-lo.

## Ficou de fora
- Entrar com a digital: não há plugin Capacitor de biometria instalado (só `@capacitor/core`), então o botão não aparece.
- "Baixar meus dados" e "Excluir conta" (E-Documentos): não existe endpoint de exportação ou exclusão para o entregador. Fica como TD.
- Meus preços por faixa de km e "Piso da área": a tela faz por zona; o piso é validado pelo servidor (a mensagem do 422 aparece na zona). Não há endpoint que devolva o piso para mostrar antes.
- OCR da CNH: não existe no backend.
- Chave Pix no Perfil: o atalho abre o extrato (onde o saque é feito); o campo "chave Pix" mascarado não existe no perfil da API.
- "Último acesso" vem do aparelho, não do servidor (`last_login_at` existe no banco mas a API de login não devolve).

## Migration
`apps/api/alembic/versions/0053_entregador_v4.py` (down_revision `0051`, reversível): `couriers.paused_until`, `couriers.online_since`, tabela `courier_pickup_ratings`.

## Backend (couriers, scores, ratings)
`apps/api/app/couriers/v4.py` (pause, today, demand, runs, earnings/week, pricing/simulate, pickup-rating, help, contexto da oferta),
`scores/service.py` (score 0 a 100 com 4 componentes, nível e variação da semana; formato antigo mantido), perfil com validade dos documentos e aceite dos termos.

## Verificação
- `npm run build:app`: ok (só avisos antigos de orçamento de CSS e do leaflet).
- `npm run lint:app`: limpo (corrigidos também erros antigos em editar-dados, avaliações, cadastro e overlays).
- `INNGEST_DEV=1 ENVIRONMENT=test uv run --with greenlet pytest -m "not mysql" tests/couriers/test_v4_entregador.py`: 9 passam.
- Pasta inteira `tests/couriers tests/scores tests/ratings tests/withdrawals`: 21 falhas em testes antigos que não toquei
  (signup sem `team_id`, CPF único no SQLite, piso de preços); nenhuma em código desta frente.
- Karma: não rodado (sem Chrome no ambiente). Specs novos: `photo-quality.spec.ts`, `cobertura-precos.spec.ts` (reescrito, o antigo estava quebrado).
