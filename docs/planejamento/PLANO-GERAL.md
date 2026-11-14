# Plano geral — Jaxegô

Criado em 14/11/2026. Pasta: `C:\Projetos\Visol-full\jaxego`. Índice de todos os projetos: `C:\Projetos\INDICE-PLANEJAMENTO-2026-11-14.pdf`.

**Posição na fila do portfólio:** 7 de 16 (em construção).

## Regra deste projeto

Decidido em 14/11: o Rota Certa morre e o Jaxegô segue. Nada vai para produção antes do contrato do meio de pagamento.

## Estado conferido

318 commits, parado desde 12/10. O STATE.md diz no cabeçalho 10 de 14 fases e 71%, e no corpo diz que as 14 fases estão completas em desenvolvimento e teste, com a produção travada pelo contrato da Safe2Pay (TD-10-0x e TD-15-01). Piloto previsto: Pádua.

## Objetivo

Levar o que está pronto em desenvolvimento a um piloto real em Pádua.

## Frentes, em ordem

| # | Frente | Arquivo a executar | Onde | Modelo | Depende de você | Situação |
|---|---|---|---|---|---|---|
| 1 | Reconciliar o estado do projeto | .planning\STATE.md | Claude Code | Sonnet 5.5 | — | a fazer |
| 2 | Destravar a produção | .planning\STATE.md (TD-10-0x e TD-15-01) | Você, depois Claude Code | Opus 5.5 lidera; execução Sonnet 5.5, documentação Haiku 5.5 | Contrato com o meio de pagamento | a fazer |
| 3 | Piloto em Pádua | .planning\STATE.md | Você e Claude Code | Opus 5.5 lidera; execução Sonnet 5.5, documentação Haiku 5.5 | Lojas e entregadores do piloto | a fazer |

## Detalhe de cada frente

### 1. Reconciliar o estado do projeto

- **Arquivo a executar:** .planning\STATE.md
- **Onde:** Claude Code
- **Modelo:** Sonnet 5.5
- **Depende de você:** —
- **Situação:** a fazer

**Passos**

1. Rodar a reconciliação do framework e corrigir a divergência entre o cabeçalho (71%) e o corpo (14 fases completas).
2. Listar o que do Rota Certa vale aproveitar antes de arquivá-lo.

**Pronto quando:** Um STATE.md que diz uma coisa só, conferida contra o código.

### 2. Destravar a produção

- **Arquivo a executar:** .planning\STATE.md (TD-10-0x e TD-15-01)
- **Onde:** Você, depois Claude Code
- **Modelo:** Opus 5.5 lidera; execução Sonnet 5.5, documentação Haiku 5.5
- **Depende de você:** Contrato com o meio de pagamento
- **Situação:** a fazer

**Passos**

1. Fechar o contrato.
2. Resolver as pendências de produção registradas como TD-10-0x e TD-15-01.
3. Subir em homologação com pagamento real de valor baixo.

**Pronto quando:** Um pagamento real conciliado de ponta a ponta.

### 3. Piloto em Pádua

- **Arquivo a executar:** .planning\STATE.md
- **Onde:** Você e Claude Code
- **Modelo:** Opus 5.5 lidera; execução Sonnet 5.5, documentação Haiku 5.5
- **Depende de você:** Lojas e entregadores do piloto
- **Situação:** a fazer

**Passos**

1. Escolher as lojas do Menu Certo que entram.
2. Recrutar os primeiros entregadores por área.
3. Rodar duas semanas e medir entrega feita, tempo e repasse.

**Pronto quando:** Duas semanas de entregas reais com repasse conferido.

## Já executado na conversa de planejamento

- Decisão registrada: Rota Certa encerrado, Jaxegô segue

## O que só você decide

- Contrato do meio de pagamento
- Lojas e entregadores do piloto

## Arranque no Claude Code

```
Leia docs/planejamento/PLANO-GERAL.md e .planning/STATE.md. Rode a reconciliação de estado, corrija a divergência do STATE e pare.
```

## Regras de execução

1. O primeiro passo de qualquer frente é confirmar no código o que o plano afirma e listar o que estiver diferente. Os planos foram escritos por leitura, sem executar teste.
2. Nenhum commit e nenhum push sem pedido seu. Trabalhar em branch.
3. Modelos: Fable 5.2 para leitura difícil, arquitetura e caracterização de código existente; Opus 5.5 para liderar plano e escrever conteúdo; Sonnet 5.5 para executar plano aprovado; Haiku 5.5 para documentação.
4. Cada passo fecha com prova: teste rodando, número medido ou captura de tela.
5. Se o plano e o código divergirem, vale o código, e o plano é corrigido antes de seguir.
