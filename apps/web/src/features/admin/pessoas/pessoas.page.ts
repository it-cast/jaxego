import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import {
  DisputaCartao,
  DisputaEtapa,
  NotaSemanal,
  PessoaEntregador,
  PessoasService,
} from './pessoas.service';

interface Coluna {
  etapa: DisputaEtapa;
  titulo: string;
  vazio: string;
}

const COLUNAS: Coluna[] = [
  { etapa: 'aberta', titulo: 'Abertas', vazio: 'Nenhuma disputa aberta.' },
  { etapa: 'ouvindo', titulo: 'Ouvindo as partes', vazio: 'Arraste aqui enquanto ouve loja e entregador.' },
  { etapa: 'decidida', titulo: 'Decididas', vazio: 'Nenhuma decisão ainda.' },
  { etapa: 'recurso', titulo: 'Recurso à plataforma', vazio: 'Nenhum recurso. Quando houver, o prazo de resposta aparece aqui.' },
];

/** Para onde cada etapa pode ir (espelha DISPUTE_STAGE_MOVES do backend + decisão). */
const MOVES: Record<DisputaEtapa, DisputaEtapa[]> = {
  aberta: ['ouvindo', 'decidida'],
  ouvindo: ['aberta', 'decidida'],
  decidida: ['recurso'],
  recurso: [],
};

const PRAZOS = [24, 48, 72, 120, 168];

function erroMsg(e: unknown, padrao: string): string {
  if (e instanceof HttpErrorResponse) {
    const m = e.error?.error?.message ?? e.error?.detail;
    if (typeof m === 'string') return m;
  }
  return padrao;
}

/**
 * Pessoas e disputas (wireframe v4 Area-Pessoas). Tabela de entregadores com nota,
 * corridas e zonas; ao lado, o escolhido com a nota das últimas 12 semanas e a
 * suspensão com motivo e prazo de recurso. Embaixo, as disputas num quadro por
 * etapa: arraste o cartão (ou use "Mover para", pelo teclado) para mudar de etapa.
 * "Decididas" só recebe com a decisão registrada.
 */
@Component({
  selector: 'jx-admin-pessoas',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <section class="jx-pp">
      <div class="jx-pp__head">
        <h1 class="jx-title">Pessoas e disputas</h1>
        <span class="jx-sp"></span>
        <div class="jx-chips">
          <span class="jx-chip jx-chip--on" aria-current="page">Entregadores {{ lista().length }}</span>
          <a class="jx-chip" routerLink="/admin/lojas">Lojas</a>
          <a class="jx-chip" routerLink="/admin/equipes">Equipes</a>
        </div>
        <label class="jx-sm jx-muted" for="pp-busca">Buscar</label>
        <input id="pp-busca" class="jx-in jx-in--busca" placeholder="Nome, CPF ou placa" [value]="busca()" (input)="buscar($any($event.target).value)" />
      </div>

      <div class="jx-pp__corpo">
        <section class="jx-box jx-box--tabela" aria-label="Entregadores">
          @if (carregando() && !lista().length) {
            <div class="jx-sk"></div><div class="jx-sk"></div><div class="jx-sk"></div>
          } @else if (!lista().length) {
            <p class="jx-vazio">{{ busca() ? 'Ninguém com esse nome, CPF ou placa.' : 'Nenhum entregador na área ainda.' }}</p>
          } @else {
            <table class="jx-t">
              <thead>
                <tr><th>Entregador</th><th>Situação</th><th>Nota</th><th>Corridas, 30 dias</th><th>Aceite, mediana</th><th>Zonas</th></tr>
              </thead>
              <tbody>
                @for (p of lista(); track p.id) {
                  <tr
                    tabindex="0"
                    [class.jx-t__sel]="p.id === selId()"
                    [attr.aria-selected]="p.id === selId()"
                    (click)="selecionar(p)"
                    (keydown.enter)="selecionar(p)"
                    (keydown.space)="$event.preventDefault(); selecionar(p)"
                  >
                    <td><span class="jx-h">{{ p.nome }}</span><br /><span class="jx-sm jx-muted">{{ veiculo(p.veiculo) }}</span></td>
                    <td><span [class]="'jx-dot ' + corSituacao(p)" aria-hidden="true"></span>{{ p.situacao }}</td>
                    <td class="jx-mono">{{ p.nota === null ? 'sem nota' : nota(p.nota) }}</td>
                    <td class="jx-mono">{{ p.corridas_30d }}</td>
                    <td class="jx-mono">{{ p.aceite_mediana_s === null ? '—' : p.aceite_mediana_s + ' s' }}</td>
                    <td class="jx-sm">{{ p.zonas.join(', ') || '—' }}</td>
                  </tr>
                }
              </tbody>
            </table>
          }
        </section>

        <aside class="jx-box jx-lado" aria-label="Entregador selecionado">
          @if (sel(); as p) {
            <div class="jx-row">
              <span class="jx-avatar" aria-hidden="true">{{ p.nome.charAt(0) }}</span>
              <span class="jx-col">
                <span class="jx-h">{{ p.nome }}</span>
                <span class="jx-sm jx-muted">
                  {{ p.nota === null ? 'sem nota' : 'nota ' + nota(p.nota) }}, {{ veiculo(p.veiculo) }}@if (p.placa) {, placa <span class="jx-mono">{{ p.placa }}</span>}
                </span>
              </span>
            </div>
            <div class="jx-barras" role="img" [attr.aria-label]="resumoSemanas()">
              @for (s of semanas(); track s.inicio; let last = $last) {
                <div class="jx-barras__b" [class.jx-barras__b--ultima]="last" [class.jx-barras__b--vazia]="s.nota === null" [style.height.%]="s.nota === null ? 6 : (s.nota / 5) * 100" [attr.title]="s.inicio + ': ' + (s.nota ?? 'sem avaliação')"></div>
              }
            </div>
            <span class="jx-sm jx-muted">Nota por semana, últimas 12 ({{ p.avaliacoes }} avaliações em 90 dias)</span>
            <div class="jx-row">
              <button type="button" class="jx-bt jx-grow" (click)="ir('/admin/entregas')">Ver corridas</button>
              <button type="button" class="jx-bt jx-grow" (click)="ir('/admin/rastro')">Ver rastro</button>
            </div>
            @if (p.status === 'active') {
              @if (!suspendendo()) {
                <button type="button" class="jx-bt jx-bt--perigo" (click)="suspendendo.set(true)">Suspender com motivo e prazo de recurso</button>
              } @else {
                <form class="jx-susp" (submit)="$event.preventDefault(); suspender(p)">
                  <label class="jx-field"><span class="jx-l">Motivo (o entregador vê)</span>
                    <textarea class="jx-in jx-in--area" rows="3" maxlength="500" [value]="motivo()" (input)="motivo.set($any($event.target).value)" required></textarea>
                  </label>
                  <label class="jx-field"><span class="jx-l">Prazo para recorrer</span>
                    <select class="jx-in" [value]="prazo()" (change)="prazo.set(+$any($event.target).value)">
                      @for (h of prazos; track h) { <option [value]="h">{{ h / 24 }} dia{{ h > 24 ? 's' : '' }}</option> }
                    </select>
                  </label>
                  <span class="jx-sm jx-muted">Sem resposta sua no prazo, a suspensão cai sozinha. Fica no rastro.</span>
                  <div class="jx-row">
                    <button type="button" class="jx-bt jx-grow" (click)="suspendendo.set(false)">Voltar</button>
                    <button type="submit" class="jx-bt jx-bt--perigo-cheio jx-grow" [disabled]="motivo().trim().length < 3 || salvando()">Suspender</button>
                  </div>
                </form>
              }
            } @else if (p.status === 'suspended') {
              <span class="jx-sm jx-aviso">Suspenso. O recurso aparece em <a routerLink="/admin/disputas">Disputas e recursos</a>.</span>
            }
          } @else {
            <span class="jx-h">Escolha alguém na tabela</span>
            <span class="jx-sm jx-muted">A nota por semana e as ações aparecem aqui.</span>
          }
          @if (msg()) { <p class="jx-sm" [class.jx-erro]="msgErro()" role="status">{{ msg() }}</p> }
        </aside>
      </div>

      <section class="jx-disp" aria-labelledby="disp-h">
        <div class="jx-row">
          <h2 id="disp-h" class="jx-h jx-h--md">Disputas</h2>
          <span class="jx-sm jx-muted">arraste o cartão para mudar de etapa, ou use "Mover para"</span>
        </div>
        @if (erroQuadro()) { <p class="jx-erro" role="alert">{{ erroQuadro() }}</p> }
        <div class="jx-quadro">
          @for (c of colunas; track c.etapa) {
            <div
              class="jx-coluna"
              [class.jx-coluna--alvo]="alvo() === c.etapa"
              (dragover)="sobre($event, c.etapa)"
              (dragleave)="alvo.set(null)"
              (drop)="soltar($event, c.etapa)"
              [attr.aria-label]="c.titulo"
              role="list"
            >
              <span class="jx-h jx-sm">{{ c.titulo }}, {{ porEtapa()[c.etapa].length }}</span>
              @for (d of porEtapa()[c.etapa]; track d.id) {
                <article
                  class="jx-cartao"
                  role="listitem"
                  draggable="true"
                  (dragstart)="iniciar($event, d)"
                  (dragend)="arrastando.set(null); alvo.set(null)"
                >
                  <span><span class="jx-mono jx-h">#{{ d.id }}</span> {{ d.reason || 'Pagamento contestado' }}</span>
                  <span class="jx-sm jx-muted">{{ d.loja_nome }} contra {{ primeiro(d.courier_nome) }}. Entrega <span class="jx-mono">#{{ d.delivery_id }}</span>.</span>
                  @if (d.stage === 'aberta' || d.stage === 'ouvindo') {
                    <span class="jx-sm" [class.jx-prazo]="diasPara(d.vence_em) <= 2">{{ prazoTexto(d.vence_em) }}</span>
                  } @else if (d.decision) {
                    <span class="jx-sm jx-muted">Decisão: {{ d.decision }}</span>
                  }
                  @if (decidindo() === d.id) {
                    <div class="jx-decidir">
                      <span class="jx-sm">Decisão administrativa (sem efeito financeiro):</span>
                      <div class="jx-row">
                        <button type="button" class="jx-bt jx-bt--sm" (click)="decidir(d, 'procedente')">Procedente</button>
                        <button type="button" class="jx-bt jx-bt--sm" (click)="decidir(d, 'improcedente')">Improcedente</button>
                        <button type="button" class="jx-bt jx-bt--sm jx-bt--g" (click)="decidindo.set(null)">Cancelar</button>
                      </div>
                    </div>
                  } @else if (moves(d).length) {
                    <label class="jx-mover">
                      <span class="jx-sr">Mover disputa #{{ d.id }} para</span>
                      <select class="jx-in jx-in--sm" (change)="mover(d, $any($event.target).value); $any($event.target).value = ''">
                        <option value="">Mover para…</option>
                        @for (m of moves(d); track m) { <option [value]="m">{{ tituloDe(m) }}</option> }
                      </select>
                    </label>
                  }
                </article>
              } @empty {
                <span class="jx-sm jx-muted">{{ c.vazio }}</span>
              }
            </div>
          }
        </div>
      </section>
    </section>
  `,
  styles: [
    `
      :host { display: block; }
      .jx-pp { display: flex; flex-direction: column; gap: var(--jx-space-4); }
      .jx-pp__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jx-space-3); }
      .jx-title { font: var(--jx-weight-bold) var(--jx-text-2xl) var(--jx-font-display); letter-spacing: -0.02em; margin: 0; }
      .jx-sp { flex: 1; }
      .jx-h { font-weight: var(--jx-weight-bold); margin: 0; }
      .jx-h--md { font-size: var(--jx-text-md); }
      .jx-mono { font-family: var(--jx-font-mono); font-variant-numeric: tabular-nums; }
      .jx-muted { color: var(--text-muted); }
      .jx-sm { font-size: var(--jx-text-sm); }
      .jx-l { font-size: var(--jx-text-xs); color: var(--text-muted); font-weight: var(--jx-weight-semibold); }
      .jx-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
      .jx-row { display: flex; align-items: center; gap: var(--jx-space-2); flex-wrap: wrap; }
      .jx-col { display: flex; flex-direction: column; flex: 1; }
      .jx-grow { flex: 1; }
      .jx-chips { display: flex; gap: var(--jx-space-2); }
      .jx-chip {
        display: inline-flex; align-items: center; min-height: 36px; padding: 0 var(--jx-space-3);
        border-radius: var(--jx-radius-full); border: 1px solid var(--border-strong); background: var(--surface);
        color: var(--text); font: var(--jx-weight-medium) var(--jx-text-sm) var(--jx-font-body); text-decoration: none;
      }
      .jx-chip--on { background: var(--text); color: var(--text-inverse); border-color: var(--text); }
      .jx-in {
        min-height: 44px; border: 1px solid var(--border-strong); border-radius: var(--jx-radius-md);
        padding: 0 var(--jx-space-3); background: var(--surface); color: var(--text); font: inherit; width: 100%;
      }
      .jx-in--busca { width: 220px; }
      .jx-in--area { padding: var(--jx-space-2) var(--jx-space-3); min-height: 80px; resize: vertical; }
      .jx-in--sm { min-height: 36px; font-size: var(--jx-text-sm); }
      .jx-in:focus-visible, .jx-bt:focus-visible, .jx-chip:focus-visible, .jx-t tbody tr:focus-visible { outline: none; box-shadow: var(--focus-ring); }
      .jx-field { display: flex; flex-direction: column; gap: var(--jx-space-1); }
      .jx-bt {
        display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 var(--jx-space-4);
        border-radius: var(--jx-radius-md); border: 1px solid var(--text); background: var(--surface); color: var(--text);
        font: var(--jx-weight-semibold) var(--jx-text-sm) var(--jx-font-body); cursor: pointer;
      }
      .jx-bt:disabled { opacity: 0.55; cursor: default; }
      .jx-bt--sm { min-height: 36px; padding: 0 var(--jx-space-3); }
      .jx-bt--g { border-color: var(--border-strong); }
      .jx-bt--perigo { border-color: var(--error); color: var(--error); }
      .jx-bt--perigo-cheio { border-color: var(--error); background: var(--error); color: var(--on-color); }
      .jx-pp__corpo { display: flex; flex-wrap: wrap; gap: var(--jx-space-4); }
      .jx-box { background: var(--surface); border: 1px solid var(--border); border-radius: var(--jx-radius-lg); }
      .jx-box--tabela { flex: 2 1 560px; min-width: 0; overflow-x: auto; align-self: flex-start; }
      .jx-lado { flex: 1 1 340px; min-width: 0; padding: var(--jx-space-4); display: flex; flex-direction: column; gap: var(--jx-space-3); align-self: flex-start; }
      .jx-t { width: 100%; border-collapse: collapse; font-size: var(--jx-text-sm); }
      .jx-t th { text-align: left; font-weight: var(--jx-weight-semibold); color: var(--text-muted); padding: var(--jx-space-2) var(--jx-space-3); border-bottom: 1px solid var(--border); white-space: nowrap; }
      .jx-t td { padding: var(--jx-space-2) var(--jx-space-3); border-bottom: 1px solid var(--border-subtle); }
      .jx-t tbody tr { cursor: pointer; }
      .jx-t tbody tr:hover { background: var(--surface-hover); }
      .jx-t__sel { background: var(--surface-sunken); }
      .jx-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 6px; background: var(--text-subtle); }
      .jx-dot--on { background: var(--success); }
      .jx-dot--teste { background: var(--warning); }
      .jx-dot--mal { background: var(--error); }
      .jx-avatar {
        width: 48px; height: 48px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center;
        background: var(--surface-sunken); font: var(--jx-weight-bold) var(--jx-text-lg) var(--jx-font-display);
      }
      .jx-barras { display: flex; align-items: flex-end; gap: 3px; height: 56px; }
      .jx-barras__b { flex: 1; background: var(--border-strong); border-radius: 2px 2px 0 0; }
      .jx-barras__b--ultima { background: var(--text); }
      .jx-barras__b--vazia { background: var(--surface-sunken); }
      .jx-susp { display: flex; flex-direction: column; gap: var(--jx-space-3); }
      .jx-disp { display: flex; flex-direction: column; gap: var(--jx-space-3); }
      .jx-quadro { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); gap: var(--jx-space-4); }
      .jx-coluna {
        display: flex; flex-direction: column; gap: var(--jx-space-2); padding: var(--jx-space-3);
        background: var(--surface-sunken); border-radius: var(--jx-radius-lg); border: 2px solid transparent; min-height: 120px;
      }
      .jx-coluna--alvo { border-color: var(--brand); border-style: dashed; }
      .jx-cartao {
        display: flex; flex-direction: column; gap: var(--jx-space-1); cursor: grab;
        background: var(--surface); border: 1px solid var(--border); border-bottom: 2px dashed var(--border-strong);
        border-radius: var(--jx-radius-md) var(--jx-radius-md) 0 0; padding: var(--jx-space-3);
      }
      .jx-cartao:active { cursor: grabbing; }
      .jx-prazo { color: var(--warning-text); font-weight: var(--jx-weight-semibold); }
      .jx-decidir { display: flex; flex-direction: column; gap: var(--jx-space-2); }
      .jx-mover { margin-top: var(--jx-space-1); }
      .jx-erro { color: var(--error); margin: 0; }
      .jx-aviso { color: var(--warning-text); }
      .jx-vazio { padding: var(--jx-space-5); color: var(--text-muted); margin: 0; }
      .jx-sk { height: 40px; margin: var(--jx-space-3); border-radius: var(--jx-radius-sm); background: var(--surface-sunken); }
    `,
  ],
})
export class AdminPessoasPage implements OnInit {
  private readonly api = inject(PessoasService);
  private readonly router = inject(Router);

  protected readonly colunas = COLUNAS;
  protected readonly prazos = PRAZOS;

  protected readonly lista = signal<PessoaEntregador[]>([]);
  protected readonly carregando = signal(true);
  protected readonly busca = signal('');
  protected readonly selId = signal<number | null>(null);
  protected readonly nota12 = signal<NotaSemanal | null>(null);
  protected readonly suspendendo = signal(false);
  protected readonly motivo = signal('');
  protected readonly prazo = signal(72);
  protected readonly salvando = signal(false);
  protected readonly msg = signal<string | null>(null);
  protected readonly msgErro = signal(false);

  protected readonly disputas = signal<DisputaCartao[]>([]);
  protected readonly erroQuadro = signal<string | null>(null);
  protected readonly arrastando = signal<DisputaCartao | null>(null);
  protected readonly alvo = signal<DisputaEtapa | null>(null);
  protected readonly decidindo = signal<number | null>(null);
  private buscaTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly sel = computed(() => this.lista().find((p) => p.id === this.selId()) ?? null);
  protected readonly semanas = computed(() => this.nota12()?.semanas ?? []);

  protected readonly porEtapa = computed(() => {
    const base: Record<DisputaEtapa, DisputaCartao[]> = { aberta: [], ouvindo: [], decidida: [], recurso: [] };
    for (const d of this.disputas()) base[d.stage]?.push(d);
    base.decidida = base.decidida.slice(0, 20);
    return base;
  });

  protected readonly resumoSemanas = computed(() => {
    const com = this.semanas().filter((s) => s.nota !== null);
    if (!com.length) return 'Sem avaliações nas últimas 12 semanas.';
    return `Nota nas últimas 12 semanas: de ${this.nota(com[0].nota!)} para ${this.nota(com[com.length - 1].nota!)}.`;
  });

  async ngOnInit(): Promise<void> {
    await Promise.all([this.carregar(), this.carregarQuadro()]);
  }

  protected veiculo(v: string): string {
    return ({ moto: 'moto', bike: 'bicicleta', bicicleta: 'bicicleta', carro: 'carro', ape: 'a pé', a_pe: 'a pé' } as Record<string, string>)[v] ?? v;
  }

  protected nota(n: number): string {
    return n.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }

  protected corSituacao(p: PessoaEntregador): string {
    if (p.status === 'suspended' || p.status === 'banned') return 'jx-dot--mal';
    if (p.status === 'pending_kyc') return 'jx-dot--teste';
    return p.online ? 'jx-dot--on' : '';
  }

  protected primeiro(n: string): string {
    return n.split(' ')[0];
  }

  protected tituloDe(e: DisputaEtapa): string {
    return COLUNAS.find((c) => c.etapa === e)?.titulo ?? e;
  }

  protected diasPara(iso: string): number {
    return Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
  }

  protected prazoTexto(iso: string): string {
    const d = this.diasPara(iso);
    if (d < 0) return `venceu há ${-d} dia${d < -1 ? 's' : ''}`;
    if (d === 0) return 'vence hoje';
    return `vence em ${d} dia${d > 1 ? 's' : ''}`;
  }

  protected moves(d: DisputaCartao): DisputaEtapa[] {
    return MOVES[d.stage] ?? [];
  }

  protected podeSoltar(etapa: DisputaEtapa): boolean {
    const d = this.arrastando();
    return !!d && this.moves(d).includes(etapa);
  }

  protected buscar(v: string): void {
    this.busca.set(v);
    if (this.buscaTimer) clearTimeout(this.buscaTimer);
    this.buscaTimer = setTimeout(() => void this.carregar(), 300);
  }

  protected async selecionar(p: PessoaEntregador): Promise<void> {
    this.selId.set(p.id);
    this.suspendendo.set(false);
    this.motivo.set('');
    this.msg.set(null);
    this.nota12.set(null);
    try {
      this.nota12.set(await this.api.notaSemanal(p.id));
    } catch {
      this.nota12.set(null);
    }
  }

  protected async suspender(p: PessoaEntregador): Promise<void> {
    this.salvando.set(true);
    try {
      await this.api.suspender(p.id, this.motivo().trim(), this.prazo());
      this.suspendendo.set(false);
      this.msgErro.set(false);
      this.msg.set(`${this.primeiro(p.nome)} suspenso. Prazo de recurso: ${this.prazo() / 24} dia(s).`);
      await this.carregar();
    } catch (e) {
      this.msgErro.set(true);
      this.msg.set(erroMsg(e, 'Não foi possível suspender.'));
    } finally {
      this.salvando.set(false);
    }
  }

  protected iniciar(ev: DragEvent, d: DisputaCartao): void {
    ev.dataTransfer?.setData('text/plain', String(d.id));
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
    this.arrastando.set(d);
  }

  protected sobre(ev: DragEvent, etapa: DisputaEtapa): void {
    if (this.podeSoltar(etapa)) {
      ev.preventDefault();
      this.alvo.set(etapa);
    } else {
      this.alvo.set(null);
    }
  }

  protected soltar(ev: DragEvent, etapa: DisputaEtapa): void {
    ev.preventDefault();
    const d = this.arrastando();
    this.alvo.set(null);
    this.arrastando.set(null);
    if (!d || d.stage === etapa) return;
    void this.mover(d, etapa);
  }

  protected async mover(d: DisputaCartao, etapa: DisputaEtapa | ''): Promise<void> {
    if (!etapa) return;
    if (!this.moves(d).includes(etapa)) {
      this.erroQuadro.set('Essa disputa não pode ir para esta etapa.');
      return;
    }
    if (etapa === 'decidida') {
      this.decidindo.set(d.id);
      return;
    }
    const antes = d.stage;
    this.disputas.update((l) => l.map((x) => (x.id === d.id ? { ...x, stage: etapa } : x)));
    try {
      await this.api.moverDisputa(d.id, etapa);
      this.erroQuadro.set(null);
    } catch (e) {
      this.disputas.update((l) => l.map((x) => (x.id === d.id ? { ...x, stage: antes } : x)));
      this.erroQuadro.set(erroMsg(e, 'Não foi possível mover a disputa.'));
    }
  }

  protected async decidir(d: DisputaCartao, outcome: 'procedente' | 'improcedente'): Promise<void> {
    try {
      await this.api.decidirDisputa(d.id, outcome);
      this.decidindo.set(null);
      this.erroQuadro.set(null);
      await this.carregarQuadro();
      this.disputas.update((l) => l.map((x) => (x.id === d.id ? { ...x, decision: x.decision ?? outcome } : x)));
    } catch (e) {
      this.erroQuadro.set(erroMsg(e, 'Não foi possível registrar a decisão.'));
    }
  }

  protected ir(path: string): void {
    void this.router.navigate([path]);
  }

  private async carregar(): Promise<void> {
    this.carregando.set(true);
    try {
      this.lista.set(await this.api.entregadores(this.busca()));
    } catch {
      this.lista.set([]);
    } finally {
      this.carregando.set(false);
    }
  }

  private async carregarQuadro(): Promise<void> {
    try {
      this.disputas.set(await this.api.quadro());
    } catch {
      this.erroQuadro.set('Não foi possível carregar as disputas.');
    }
  }
}
