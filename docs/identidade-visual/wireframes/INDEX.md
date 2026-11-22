# wireframes/ — INDEX

> Pasta para wireframes navegáveis (.html, .jsx, .tsx, .svg, .pdf). Claude lê estes arquivos como referência de **layout e hierarquia** ao implementar sprints.

## Convenções

- Um arquivo por tela ou por fluxo (não jogar tudo em um HTML gigante)
- Nome descritivo: `<feature>-<variante>.<ext>` — ex: `create-listing-mobile.html`, `checkout-desktop.pdf`
- Se gerado por IA (v0, Lovable, Bolt), anotar no INDEX qual ferramenta e prompt usado (útil para regenerar)

## Arquivos

### v4/ (31 telas + index.html) — relevância: **alta** (proposta de layout, ainda não implementada)
- Origem: gerado com Claude em 2026-11-21, a partir do código real (`apps/web`, `apps/app`), da auditoria de frontend e dos tokens v3 (ADR-015). Abra `v4/index.html` para navegar.
- Modelo: a linha de etapas (7 estados da entrega) como elemento recorrente; mapa como chão; trilho estreito + barra de comando na web; mapa em cima e folha embaixo no app.
- Superfícies: loja web (6), app do entregador Ionic (18), admin da área (4), plataforma (1), rastreio público (1), padrões (1).
- A etiqueta "novo" marca recurso que o sistema não tem; vários dependem de backend futuro (MR-8 tempo real, MR-9 despacho). Dados são de exemplo.
- Relacionado: DEC-007 (campos de cadastro/login, migration 0051) e TD-V4-01. Implementar passa por `/gsd:ui-phase` (UI-SPEC) — estes HTML são referência de layout e hierarquia, não contrato de tokens.
- `prototipo.html` (raiz desta pasta) continua sendo o protótipo v1, histórico.

<!-- Preencher conforme adicionar. Exemplo abaixo: -->

<!--
### create-listing-mobile.html
- Ferramenta: v0.dev
- Prompt resumido: "tela de criação de anúncio mobile, paleta brand (azul), campos: título, descrição, categoria, preço, fotos"
- Relacionado ao sprint: sprint-03-create-listing
- Notas: layout final; cores devem vir de tokens.json (wireframe usa #3b82f6, tokens usa color.brand.500 que é o mesmo mas respeite o token)

### checkout-flow.pdf
- Origem: Figma — projeto "acme-v2"
- Relacionado: milestone M4-pagamento
- Notas: fluxo completo em 4 telas; olhar página 3 para edge case de cartão recusado
-->

## Última revisão: 2026-11-21
