import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { FaIconComponent } from '@fortawesome/angular-fontawesome';
import { faPause, faPlay } from '@fortawesome/free-solid-svg-icons';
import { MapaDestino, MapaPessoa, MapaZona, TorreMapComponent } from './torre-map.component';
import { PrecisaItem, Replay, Torre, TorreService } from './torre.service';

type Modo = 'vivo' | 'replay';

const POLL_MS = 15_000;

function hojeLocal(offsetDias = 0): string {
  const d = new Date(Date.now() - offsetDias * 86_400_000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Torre de controle do admin da área (wireframe v4 Area-Torre). O mapa é o chão:
 * entregadores ao vivo (tangerina = em corrida, azul-noite = livre), destinos em
 * verde e zonas com o número de quem atende. Ao lado, "Precisa de você" com as
 * ações que destravam o turno; embaixo, pedidos por entregador online hora a hora.
 * "Replay do turno" reproduz as posições gravadas (7 dias, minuto a minuto).
 */
@Component({
  selector: 'jx-admin-torre',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TorreMapComponent, FaIconComponent],
  template: `
    <section class="jx-torre">
      <h1 class="jx-sr">Torre de controle</h1>
      <div class="jx-torre__numeros">
        @if (dados(); as d) {
          <span class="jx-num"><span class="jx-num__l">Online</span> <span class="jx-num__v">{{ d.numeros.online }}</span></span>
          <span class="jx-num"><span class="jx-num__l">Em corrida</span> <span class="jx-num__v">{{ d.numeros.em_corrida }}</span></span>
          <span class="jx-num"><span class="jx-num__l">Entregas hoje</span> <span class="jx-num__v">{{ d.numeros.entregas_hoje }}</span></span>
          <span class="jx-num">
            <span class="jx-num__l">Tempo até o aceite, mediana</span>
            <span class="jx-num__v">{{ d.numeros.mediana_aceite_s === null ? '—' : d.numeros.mediana_aceite_s + ' s' }}</span>
          </span>
        } @else {
          <span class="jx-sk" style="width: 420px"></span>
        }
        <span class="jx-sp"></span>
        <div class="jx-chips" role="group" aria-label="Modo do mapa">
          <button type="button" class="jx-chip" [class.jx-chip--on]="modo() === 'vivo'" [attr.aria-pressed]="modo() === 'vivo'" (click)="setModo('vivo')">Ao vivo</button>
          <button type="button" class="jx-chip" [class.jx-chip--on]="modo() === 'replay'" [attr.aria-pressed]="modo() === 'replay'" (click)="setModo('replay')">Replay do turno</button>
        </div>
      </div>

      @if (modo() === 'replay') {
        <div class="jx-replay" role="group" aria-label="Replay do turno">
          <label class="jx-field">
            <span class="jx-field__l">Dia</span>
            <select class="jx-in" [value]="replayDia()" (change)="replayDia.set($any($event.target).value); carregarReplay()">
              @for (d of dias; track d.valor) {
                <option [value]="d.valor">{{ d.rotulo }}</option>
              }
            </select>
          </label>
          <label class="jx-field">
            <span class="jx-field__l">Das</span>
            <input class="jx-in jx-in--h" type="number" min="0" max="23" [value]="replayDe()" (change)="replayDe.set(+$any($event.target).value); carregarReplay()" />
          </label>
          <label class="jx-field">
            <span class="jx-field__l">Até</span>
            <input class="jx-in jx-in--h" type="number" min="1" max="24" [value]="replayAte()" (change)="replayAte.set(+$any($event.target).value); carregarReplay()" />
          </label>
          <button type="button" class="jx-bt" [disabled]="!quadros()" (click)="tocar()" [attr.aria-label]="tocando() ? 'Pausar' : 'Reproduzir'">
            <fa-icon [icon]="tocando() ? iconPause : iconPlay" aria-hidden="true" />
            {{ tocando() ? 'Pausar' : 'Reproduzir' }}
          </button>
          <input
            class="jx-replay__slider"
            type="range"
            min="0"
            [max]="Math.max(0, (quadros() ?? 1) - 1)"
            [value]="quadro()"
            (input)="quadro.set(+$any($event.target).value)"
            aria-label="Momento do turno"
          />
          <span class="jx-mono jx-replay__hora">{{ horaQuadro() }}</span>
        </div>
      }

      <div class="jx-torre__corpo">
        <div class="jx-torre__mapa">
          <jx-torre-map
            [zonas]="zonasMapa()"
            [pessoas]="pessoasMapa()"
            [destinos]="destinosMapa()"
            [ariaLabel]="resumoMapa()"
            (zonaClick)="abrirZona($event)"
          >
            <div class="jx-legenda" aria-hidden="true">
              <span><span class="jx-dot jx-dot--corrida"></span>em corrida</span>
              <span><span class="jx-dot"></span>livre</span>
              @if (modo() === 'vivo') { <span><span class="jx-dot jx-dot--destino"></span>destino</span> }
            </div>
            @if (modo() === 'vivo' && semCoberturaAgora(); as z) {
              <div class="jx-alerta-mapa"><strong>{{ z }}</strong> sem cobertura agora</div>
            }
            @if (modo() === 'replay' && replayVazio()) {
              <div class="jx-alerta-mapa jx-alerta-mapa--neutro">Nenhuma posição gravada nesse horário.</div>
            }
          </jx-torre-map>
        </div>

        <section class="jx-precisa" aria-labelledby="precisa-h">
          <div class="jx-precisa__head">
            <h2 id="precisa-h" class="jx-h">Precisa de você</h2>
            <span class="jx-sp"></span>
            <span class="jx-mono jx-muted">{{ dados()?.precisa?.length ?? 0 }}</span>
          </div>
          @if (erro()) {
            <p class="jx-erro" role="alert">{{ erro() }}</p>
          }
          @if (dados() && !dados()!.precisa.length) {
            <div class="jx-vazio">
              <strong>Nada parado agora.</strong>
              <span class="jx-muted">Entregas sem entregador, disputas no prazo e zonas sem ninguém aparecem aqui.</span>
            </div>
          }
          @for (p of dados()?.precisa ?? []; track $index) {
            <article class="jx-card" [class.jx-card--alta]="p.severidade === 'alta'">
              <div class="jx-card__t">
                <span class="jx-dot" [class.jx-dot--alta]="p.severidade === 'alta'" [class.jx-dot--media]="p.severidade === 'media'" aria-hidden="true"></span>
                <span class="jx-h jx-card__titulo">{{ p.titulo }}</span>
              </div>
              @if (p.detalhe) { <span class="jx-muted jx-sm">{{ p.detalhe }}</span> }
              <div class="jx-card__acoes">
                @switch (p.tipo) {
                  @case ('entrega_parada') {
                    <button type="button" class="jx-bt jx-bt--p" [disabled]="enviando() === p.delivery_id" (click)="redespachar(p)">
                      {{ enviando() === p.delivery_id ? 'Enviando…' : 'Redespachar para todos' }}
                    </button>
                    <button type="button" class="jx-bt" (click)="ir('/admin/entregas')">Abrir entregas</button>
                  }
                  @case ('cadastros') {
                    <button type="button" class="jx-bt" (click)="ir('/admin/equipes')">Falar com as equipes</button>
                  }
                  @case ('disputa') {
                    <button type="button" class="jx-bt" (click)="ir('/admin/pessoas')">Abrir disputa</button>
                  }
                  @case ('recurso') {
                    <button type="button" class="jx-bt" (click)="ir('/admin/disputas')">Abrir recurso</button>
                  }
                  @case ('zona_sem_cobertura') {
                    <button type="button" class="jx-bt" (click)="abrirZona(p.zona_id!)">Ver quem pode cobrir</button>
                  }
                }
              </div>
            </article>
          }
          @if (aviso()) { <p class="jx-ok" role="status">{{ aviso() }}</p> }
        </section>
      </div>

      <section class="jx-faixa" aria-labelledby="faixa-h">
        <div class="jx-faixa__head">
          <h2 id="faixa-h" class="jx-h">Pedidos por entregador online, hora a hora</h2>
          <span class="jx-sp"></span>
          <span class="jx-sm jx-muted">quanto mais escuro, mais falta entregador</span>
        </div>
        <div class="jx-faixa__barras" role="img" [attr.aria-label]="resumoFaixa()">
          @for (h of faixa(); track h.hora) {
            <div class="jx-faixa__b" [style.background]="corFaixa(h.razao)" [attr.title]="h.hora + 'h: ' + h.pedidos + ' pedidos, ' + h.online + ' online'"></div>
          }
        </div>
        <div class="jx-faixa__horas jx-mono" aria-hidden="true">
          @for (h of faixa(); track h.hora) { <span>{{ h.hora }}h</span> }
        </div>
      </section>
    </section>
  `,
  styles: [
    `
      :host { display: block; }
      .jx-torre { display: flex; flex-direction: column; gap: var(--jx-space-4); min-height: 100%; }
      .jx-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
      .jx-sp { flex: 1; }
      .jx-h { font-weight: var(--jx-weight-bold); letter-spacing: -0.02em; margin: 0; font-size: var(--jx-text-md); }
      .jx-mono { font-family: var(--jx-font-mono); font-variant-numeric: tabular-nums; }
      .jx-muted { color: var(--text-muted); }
      .jx-sm { font-size: var(--jx-text-sm); }
      .jx-torre__numeros { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jx-space-5); }
      .jx-num__l { font-size: var(--jx-text-sm); color: var(--text-muted); }
      .jx-num__v { font: var(--jx-weight-bold) var(--jx-text-xl) var(--jx-font-mono); font-variant-numeric: tabular-nums; }
      .jx-chips { display: inline-flex; gap: var(--jx-space-2); }
      .jx-chip {
        min-height: 36px; padding: 0 var(--jx-space-3); border-radius: var(--jx-radius-full);
        border: 1px solid var(--border-strong); background: var(--surface); color: var(--text);
        font: var(--jx-weight-medium) var(--jx-text-sm) var(--jx-font-body); cursor: pointer;
      }
      .jx-chip--on { background: var(--text); color: var(--text-inverse); border-color: var(--text); }
      .jx-chip:focus-visible, .jx-bt:focus-visible, .jx-in:focus-visible { outline: none; box-shadow: var(--focus-ring); }
      .jx-replay {
        display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--jx-space-3);
        padding: var(--jx-space-3); border: 1px solid var(--border); border-radius: var(--jx-radius-lg); background: var(--surface);
      }
      .jx-replay__slider { flex: 1 1 240px; accent-color: var(--brand); min-height: 44px; }
      .jx-replay__hora { min-width: 56px; font-weight: var(--jx-weight-bold); }
      .jx-field { display: flex; flex-direction: column; gap: var(--jx-space-1); }
      .jx-field__l { font-size: var(--jx-text-xs); color: var(--text-muted); font-weight: var(--jx-weight-semibold); }
      .jx-in {
        min-height: 44px; border: 1px solid var(--border-strong); border-radius: var(--jx-radius-md);
        padding: 0 var(--jx-space-3); background: var(--surface); color: var(--text); font: inherit;
      }
      .jx-in--h { width: 84px; font-family: var(--jx-font-mono); }
      .jx-bt {
        display: inline-flex; align-items: center; justify-content: center; gap: var(--jx-space-2);
        min-height: 44px; padding: 0 var(--jx-space-4); border-radius: var(--jx-radius-md);
        border: 1px solid var(--text); background: var(--surface); color: var(--text);
        font: var(--jx-weight-semibold) var(--jx-text-sm) var(--jx-font-body); cursor: pointer; text-decoration: none;
      }
      .jx-bt:disabled { opacity: 0.55; cursor: default; }
      .jx-bt--p { background: var(--brand); border-color: var(--brand); color: var(--brand-contrast); flex: 1; }
      .jx-torre__corpo { display: flex; flex-wrap: wrap; gap: var(--jx-space-4); flex: 1; }
      .jx-torre__mapa { flex: 2.4 1 560px; min-height: 520px; min-width: 0; }
      .jx-torre__mapa jx-torre-map { min-height: 520px; }
      .jx-legenda {
        position: absolute; left: var(--jx-space-3); top: var(--jx-space-3); z-index: 500;
        display: flex; flex-direction: column; gap: var(--jx-space-1);
        padding: var(--jx-space-2) var(--jx-space-3); border-radius: var(--jx-radius-md);
        background: var(--surface); border: 1px solid var(--border); font-size: var(--jx-text-xs);
      }
      .jx-alerta-mapa {
        position: absolute; right: var(--jx-space-3); bottom: var(--jx-space-3); z-index: 500;
        padding: var(--jx-space-2) var(--jx-space-3); border-radius: var(--jx-radius-md);
        background: var(--surface); border: 1px solid var(--error); font-size: var(--jx-text-sm);
      }
      .jx-alerta-mapa--neutro { border-color: var(--border); }
      .jx-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 6px; background: var(--text); }
      .jx-dot--corrida { background: var(--brand); }
      .jx-dot--destino { background: var(--success); }
      .jx-dot--alta { background: var(--error); }
      .jx-dot--media { background: var(--warning); }
      .jx-precisa { flex: 1 1 360px; min-width: 0; display: flex; flex-direction: column; gap: var(--jx-space-3); }
      .jx-precisa__head { display: flex; align-items: center; gap: var(--jx-space-2); }
      .jx-card {
        display: flex; flex-direction: column; gap: var(--jx-space-2);
        background: var(--surface); border: 1px solid var(--border); border-bottom: 2px dashed var(--border-strong);
        border-radius: var(--jx-radius-md) var(--jx-radius-md) 0 0; padding: var(--jx-space-3) var(--jx-space-4);
      }
      .jx-card__t { display: flex; align-items: center; }
      .jx-card__titulo { flex: 1; font-size: var(--jx-text-sm); }
      .jx-card__acoes { display: flex; flex-wrap: wrap; gap: var(--jx-space-2); }
      .jx-card__acoes .jx-bt:not(.jx-bt--p) { flex: 0 1 auto; }
      .jx-vazio { display: flex; flex-direction: column; gap: var(--jx-space-1); padding: var(--jx-space-4); border: 1px dashed var(--border-strong); border-radius: var(--jx-radius-md); }
      .jx-erro { color: var(--error); margin: 0; }
      .jx-ok { color: var(--success); margin: 0; font-size: var(--jx-text-sm); }
      .jx-faixa {
        display: flex; flex-direction: column; gap: var(--jx-space-2);
        background: var(--surface); border: 1px solid var(--border); border-radius: var(--jx-radius-lg);
        padding: var(--jx-space-3) var(--jx-space-4);
      }
      .jx-faixa__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jx-space-2); }
      .jx-faixa__barras, .jx-faixa__horas { display: flex; gap: 4px; }
      .jx-faixa__b { flex: 1; height: 28px; border-radius: var(--jx-radius-sm); }
      .jx-faixa__horas span { flex: 1; font-size: var(--jx-text-xs); color: var(--text-muted); }
      .jx-sk { display: inline-block; height: 20px; border-radius: var(--jx-radius-sm); background: var(--surface-sunken); }
      @media (prefers-reduced-motion: no-preference) {
        .jx-faixa__b { transition: background 200ms var(--jx-motion-easing); }
      }
    `,
  ],
})
export class AdminTorrePage implements OnInit {
  private readonly api = inject(TorreService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Math = Math;
  protected readonly iconPlay = faPlay;
  protected readonly iconPause = faPause;

  protected readonly dados = signal<Torre | null>(null);
  protected readonly erro = signal<string | null>(null);
  protected readonly aviso = signal<string | null>(null);
  protected readonly enviando = signal<number | null>(null);
  protected readonly modo = signal<Modo>('vivo');

  protected readonly replay = signal<Replay | null>(null);
  protected readonly replayDia = signal(hojeLocal());
  protected readonly replayDe = signal(Math.max(0, new Date().getHours() - 4));
  protected readonly replayAte = signal(Math.min(24, new Date().getHours() + 1));
  protected readonly quadro = signal(0);
  protected readonly tocando = signal(false);
  private timer: ReturnType<typeof setInterval> | null = null;
  private playTimer: ReturnType<typeof setInterval> | null = null;

  protected readonly dias = Array.from({ length: 7 }, (_, i) => ({
    valor: hojeLocal(i),
    rotulo: i === 0 ? 'Hoje' : i === 1 ? 'Ontem' : hojeLocal(i).split('-').reverse().slice(0, 2).join('/'),
  }));

  protected readonly quadros = computed(() => this.replay()?.quadros.length ?? 0);
  protected readonly replayVazio = computed(() => this.replay() !== null && this.quadros() === 0);

  protected readonly horaQuadro = computed(() => {
    const q = this.replay()?.quadros[this.quadro()];
    if (!q) return '--:--';
    return new Date(q.t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  });

  protected readonly zonasMapa = computed<MapaZona[]>(() =>
    (this.dados()?.zonas ?? []).map((z) => ({
      id: z.id,
      nome: z.nome,
      boundary: z.boundary,
      rotulo: `${z.nome}, ${z.entregadores}`,
      alerta: z.entregadores === 0,
    }))
  );

  protected readonly pessoasMapa = computed<MapaPessoa[]>(() => {
    if (this.modo() === 'replay') {
      const r = this.replay();
      const q = r?.quadros[this.quadro()];
      if (!r || !q) return [];
      return q.entregadores.map((p) => ({
        id: p.id,
        nome: r.nomes[String(p.id)] ?? 'Entregador',
        lat: p.lat,
        lng: p.lng,
        emCorrida: p.em_corrida,
      }));
    }
    return (this.dados()?.entregadores ?? [])
      .filter((c) => c.lat !== null && c.lng !== null)
      .map((c) => ({ id: c.id, nome: c.nome, lat: c.lat!, lng: c.lng!, emCorrida: c.em_corrida }));
  });

  protected readonly destinosMapa = computed<MapaDestino[]>(() =>
    this.modo() === 'replay'
      ? []
      : (this.dados()?.destinos ?? [])
          .filter((d) => d.state !== 'CRIADA')
          .map((d) => ({ id: d.delivery_id, lat: d.lat, lng: d.lng }))
  );

  protected readonly semCoberturaAgora = computed(() => {
    const z = (this.dados()?.zonas ?? []).find((x) => x.online === 0);
    return z?.nome ?? null;
  });

  protected readonly resumoMapa = computed(() => {
    const d = this.dados();
    if (!d) return 'Mapa da área carregando';
    return `Mapa da área: ${d.numeros.online} entregadores online, ${d.numeros.em_corrida} em corrida, ${d.zonas.length} zonas.`;
  });

  protected readonly faixa = computed(() => {
    const f = this.dados()?.faixa ?? [];
    const comDado = f.filter((h) => h.pedidos || h.online).map((h) => h.hora);
    const ini = Math.min(11, ...(comDado.length ? comDado : [11]));
    const fim = Math.max(22, ...(comDado.length ? comDado : [22]));
    return f.filter((h) => h.hora >= ini && h.hora <= fim);
  });

  private readonly maxRazao = computed(() => Math.max(1, ...this.faixa().map((h) => h.razao)));

  protected readonly resumoFaixa = computed(() => {
    const pior = [...this.faixa()].sort((a, b) => b.razao - a.razao)[0];
    if (!pior || !pior.razao) return 'Sem pedidos hoje ainda.';
    return `Maior falta de entregadores às ${pior.hora}h: ${pior.pedidos} pedidos para ${pior.online} online.`;
  });

  async ngOnInit(): Promise<void> {
    await this.carregar();
    this.timer = setInterval(() => {
      if (document.visibilityState === 'visible' && this.modo() === 'vivo') void this.carregar();
    }, POLL_MS);
    this.destroyRef.onDestroy(() => {
      if (this.timer) clearInterval(this.timer);
      this.pararReplay();
    });
  }

  protected corFaixa(razao: number): string {
    const pct = Math.round((razao / this.maxRazao()) * 100);
    return `color-mix(in srgb, var(--text) ${pct}%, var(--surface-sunken))`;
  }

  protected setModo(m: Modo): void {
    this.modo.set(m);
    if (m === 'replay' && !this.replay()) void this.carregarReplay();
    if (m === 'vivo') this.pararReplay();
  }

  protected async carregarReplay(): Promise<void> {
    this.pararReplay();
    try {
      const de = Math.max(0, Math.min(23, this.replayDe()));
      const ate = Math.max(de + 1, Math.min(24, this.replayAte()));
      this.replay.set(await this.api.replay(this.replayDia(), de, ate));
      this.quadro.set(0);
    } catch {
      this.erro.set('Não foi possível carregar o replay desse dia.');
    }
  }

  protected tocar(): void {
    if (this.tocando()) {
      this.pararReplay();
      return;
    }
    if (this.quadro() >= this.quadros() - 1) this.quadro.set(0);
    this.tocando.set(true);
    this.playTimer = setInterval(() => {
      if (this.quadro() >= this.quadros() - 1) this.pararReplay();
      else this.quadro.update((q) => q + 1);
    }, 400);
  }

  private pararReplay(): void {
    if (this.playTimer) clearInterval(this.playTimer);
    this.playTimer = null;
    this.tocando.set(false);
  }

  protected async redespachar(p: PrecisaItem): Promise<void> {
    if (!p.delivery_id) return;
    this.enviando.set(p.delivery_id);
    this.aviso.set(null);
    try {
      const r = await this.api.redespachar(p.delivery_id);
      this.aviso.set(
        r.enfileirada
          ? `#${p.delivery_id}: ofertas reenviadas para todos os entregadores que atendem.`
          : `#${p.delivery_id}: não deu para reenviar agora. Tente de novo em instantes.`
      );
      await this.carregar();
    } catch {
      this.aviso.set(`#${p.delivery_id} já foi aceita ou cancelada.`);
      await this.carregar();
    } finally {
      this.enviando.set(null);
    }
  }

  protected abrirZona(id: number): void {
    void this.router.navigate(['/admin/zonas'], { queryParams: { zona: id } });
  }

  protected ir(path: string): void {
    void this.router.navigate([path]);
  }

  private async carregar(): Promise<void> {
    try {
      this.dados.set(await this.api.torre());
      this.erro.set(null);
    } catch {
      this.erro.set('Não foi possível atualizar a torre. Tentamos de novo em 15 segundos.');
    }
  }
}
