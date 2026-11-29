import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { formatCents, maskBrl, parseBrl } from '@jaxego/shared/util/money';
import { AdminAreaConfigService } from '../area-config/area-config.service';
import { MapaZona, TorreMapComponent } from '../torre/torre-map.component';
import {
  AdminZonasService,
  Zona,
  ZonaCobertura,
  ZonaPrecos,
  ZonaSimulacao,
} from './zonas.service';

type Ferramenta = 'selecionar' | 'dividir' | 'juntar';

function erroMsg(e: unknown, padrao: string): string {
  if (e instanceof HttpErrorResponse) {
    const m = e.error?.error?.message ?? e.error?.detail;
    if (typeof m === 'string') return m;
  }
  return padrao;
}

/**
 * Zonas e pisos (wireframe v4 Area-Zonas). O mapa mostra cada zona com quantos
 * entregadores a atendem (vazado vermelho = ninguém). Ao lado, a zona escolhida:
 * nome, piso do frete, arquivar e a faixa de preços que os entregadores definiram.
 * Ferramentas: desenhar/editar vértices (editor existente), dividir por uma linha,
 * juntar duas e simular o efeito de um piso novo. Toda mudança de piso vai pro rastro.
 */
@Component({
  selector: 'jx-admin-zonas-pisos',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TorreMapComponent, RouterLink],
  template: `
    <section class="jx-zp">
      <div class="jx-zp__head">
        <h1 class="jx-title">Zonas e pisos</h1>
        <span class="jx-sp"></span>
        <div class="jx-chips" role="toolbar" aria-label="Ferramentas de zona">
          <a class="jx-chip" routerLink="/admin/zonas/editar">Desenhar zona</a>
          <a class="jx-chip" routerLink="/admin/zonas/editar" [queryParams]="sel() ? { zona: sel()!.id } : {}">Editar vértices</a>
          <button type="button" class="jx-chip" [class.jx-chip--on]="ferramenta() === 'dividir'" [attr.aria-pressed]="ferramenta() === 'dividir'" [disabled]="!sel()" (click)="usar('dividir')">Dividir</button>
          <button type="button" class="jx-chip" [class.jx-chip--on]="ferramenta() === 'juntar'" [attr.aria-pressed]="ferramenta() === 'juntar'" [disabled]="zonasAtivas().length < 2" (click)="usar('juntar')">Juntar duas</button>
          <a class="jx-chip" routerLink="/admin/bairros">Bairros do catálogo</a>
        </div>
      </div>

      @if (ferramenta() === 'dividir' && sel(); as z) {
        <div class="jx-modo" role="status">
          <span><strong>Dividir {{ z.name }}:</strong> clique no mapa para marcar a linha de corte, de um lado ao outro da zona ({{ linha().length }} pontos).</span>
          <label class="jx-inline"><span class="jx-l">Nome da parte maior</span><input class="jx-in" [value]="nomeA()" (input)="nomeA.set($any($event.target).value)" /></label>
          <label class="jx-inline"><span class="jx-l">Nome da parte nova</span><input class="jx-in" [value]="nomeB()" (input)="nomeB.set($any($event.target).value)" /></label>
          <button type="button" class="jx-bt" (click)="linha.set([])" [disabled]="!linha().length">Limpar linha</button>
          <button type="button" class="jx-bt jx-bt--p" [disabled]="linha().length < 2 || salvando()" (click)="dividir()">Dividir zona</button>
          <button type="button" class="jx-bt jx-bt--g" (click)="usar('selecionar')">Cancelar</button>
        </div>
      }
      @if (ferramenta() === 'juntar') {
        <div class="jx-modo" role="status">
          <span><strong>Juntar:</strong> {{ juntarA() ? nomeDe(juntarA()!) : 'clique na primeira zona' }} + {{ juntarB() ? nomeDe(juntarB()!) : 'clique na segunda' }}</span>
          <label class="jx-inline"><span class="jx-l">Nome da zona unida</span><input class="jx-in" [value]="nomeJunta()" (input)="nomeJunta.set($any($event.target).value)" /></label>
          <button type="button" class="jx-bt jx-bt--p" [disabled]="!juntarA() || !juntarB() || salvando()" (click)="juntar()">Juntar zonas</button>
          <button type="button" class="jx-bt jx-bt--g" (click)="usar('selecionar')">Cancelar</button>
        </div>
      }
      @if (erro()) { <p class="jx-erro" role="alert">{{ erro() }}</p> }
      @if (ok()) { <p class="jx-ok" role="status">{{ ok() }}</p> }

      <div class="jx-zp__corpo">
        <div class="jx-zp__mapa">
          <jx-torre-map
            [zonas]="zonasMapa()"
            [linha]="linha()"
            ariaLabel="Mapa das zonas da área com o número de entregadores de cada uma"
            (zonaClick)="clicarZona($event)"
            (mapaClick)="clicarMapa($event)"
          >
            <div class="jx-legenda">O número é quantos entregadores atendem a zona</div>
            @if (sel(); as z) {
              <div class="jx-sim">
                <div class="jx-row"><span class="jx-h">Simular cobertura</span></div>
                <label class="jx-inline">
                  <span class="jx-l">Piso de {{ z.name }} em</span>
                  <input class="jx-in jx-mono" inputmode="numeric" [value]="simPiso()" (input)="simPiso.set(maskBrl($any($event.target).value))" (change)="simular()" />
                </label>
                @if (sim(); as s) {
                  <span class="jx-sm">
                    @if (s.atraidos.length) {
                      Com {{ fmt(s.piso_simulado_cents) }}, {{ s.atraidos.length }} entregador{{ s.atraidos.length > 1 ? 'es' : '' }} que hoje não atende{{ s.atraidos.length > 1 ? 'm' : '' }} {{ s.zona }} passa{{ s.atraidos.length > 1 ? 'm' : '' }} a ganhar mais lá do que cobra{{ s.atraidos.length > 1 ? 'm' : '' }} nas zonas onde está{{ s.atraidos.length > 1 ? 'ão' : '' }}.
                    } @else {
                      Com {{ fmt(s.piso_simulado_cents) }}, ninguém de fora passa a ganhar mais em {{ s.zona }}.
                    }
                    @if (s.sobem.length) { {{ s.sobem.length }} dos {{ s.atendem_hoje }} que já atendem sobem até o piso. }
                  </span>
                  @if (s.atraidos.length) {
                    <span class="jx-sm jx-muted">{{ nomes(s.atraidos) }}</span>
                  }
                } @else {
                  <span class="jx-sm jx-muted">Digite um piso e veja quem passa a ganhar mais na zona. Nada é gravado.</span>
                }
              </div>
            }
          </jx-torre-map>
        </div>

        <aside class="jx-zp__lado" aria-label="Zona selecionada">
          @if (sel(); as z) {
            <div class="jx-box">
              <div class="jx-row">
                <span class="jx-dot" aria-hidden="true"></span>
                <h2 class="jx-h jx-h--lg">{{ z.name }}</h2>
                <span class="jx-sp"></span>
                <button type="button" class="jx-bt jx-bt--g" [disabled]="salvando()" (click)="arquivar(z)">{{ z.archived_at ? 'Reabrir' : 'Arquivar' }}</button>
              </div>
              @if (z.archived_at) { <span class="jx-sm jx-aviso">Arquivada: fora do mapa e do despacho.</span> }
              <label class="jx-field"><span class="jx-l">Nome da zona</span><input class="jx-in" [value]="nome()" (input)="nome.set($any($event.target).value)" /></label>
              <div class="jx-row jx-row--top">
                <label class="jx-field jx-grow"><span class="jx-l">Piso do frete</span><input class="jx-in jx-mono" inputmode="numeric" placeholder="sem piso" [value]="piso()" (input)="piso.set(maskBrl($any($event.target).value))" /></label>
                <div class="jx-field jx-grow"><span class="jx-l">Tempo por oferta</span><span class="jx-in jx-in--ro jx-mono">{{ timeoutOferta() ?? '—' }} s</span></div>
              </div>
              <span class="jx-sm jx-muted">O tempo por oferta vale para a área toda: mude em <a routerLink="/admin/config">Ajustes</a>.</span>
              <div class="jx-field">
                <span class="jx-l">Entregadores na zona</span>
                <span class="jx-sm">{{ cov(z.id).total }} atendem, {{ cov(z.id).online }} online agora</span>
              </div>
              <button type="button" class="jx-bt jx-bt--p" [disabled]="salvando() || !mudou()" (click)="salvar(z)">{{ salvando() ? 'Salvando…' : 'Salvar zona' }}</button>
              <span class="jx-sm jx-muted">Toda mudança de piso fica no rastro, com quem mudou e quando.</span>
            </div>
            <div class="jx-box">
              <span class="jx-h">Preços que os entregadores definiram</span>
              @if (precos(); as p) {
                @if (p.entregadores) {
                  <div class="jx-row jx-sm">
                    <span class="jx-muted">Menor</span><span class="jx-mono">{{ fmt(p.menor_cents!) }}</span><span class="jx-sp"></span>
                    <span class="jx-muted">Mediana</span><span class="jx-mono jx-h">{{ fmt(p.mediana_cents!) }}</span><span class="jx-sp"></span>
                    <span class="jx-muted">Maior</span><span class="jx-mono">{{ fmt(p.maior_cents!) }}</span>
                  </div>
                  <div class="jx-faixa" role="img" [attr.aria-label]="'Mediana ' + fmt(p.mediana_cents!) + ', de ' + fmt(p.menor_cents!) + ' a ' + fmt(p.maior_cents!)">
                    <div class="jx-faixa__fill" [style.width.%]="posMediana(p)"></div>
                    @if (p.piso_cents) { <div class="jx-faixa__piso" [style.left.%]="posPiso(p)" title="piso"></div> }
                  </div>
                  <span class="jx-sm jx-muted">{{ p.entregadores }} entregador{{ p.entregadores > 1 ? 'es' : '' }} com preço. A área define o piso. O preço é de cada entregador.</span>
                } @else {
                  <span class="jx-sm jx-muted">Nenhum entregador definiu preço para esta zona ainda.</span>
                }
              } @else {
                <span class="jx-sk"></span>
              }
            </div>
          } @else if (carregado()) {
            <div class="jx-box">
              @if (zonas().length) {
                <span class="jx-h">Escolha uma zona no mapa</span>
                <span class="jx-sm jx-muted">Clique numa zona para ver o piso, os preços e simular.</span>
              } @else {
                <span class="jx-h">Nenhuma zona ainda</span>
                <span class="jx-sm jx-muted">Desenhe a primeira zona da cidade para o despacho funcionar.</span>
                <a class="jx-bt jx-bt--p" routerLink="/admin/zonas/editar">Desenhar zona</a>
              }
            </div>
          }
          @if (arquivadas().length) {
            <div class="jx-box">
              <span class="jx-h">Arquivadas</span>
              @for (z of arquivadas(); track z.id) {
                <button type="button" class="jx-link" (click)="selecionar(z.id)">{{ z.name }}</button>
              }
            </div>
          }
        </aside>
      </div>
    </section>
  `,
  styles: [
    `
      :host { display: block; }
      .jx-zp { display: flex; flex-direction: column; gap: var(--jx-space-4); }
      .jx-zp__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jx-space-3); }
      .jx-title { font: var(--jx-weight-bold) var(--jx-text-2xl) var(--jx-font-display); letter-spacing: -0.02em; margin: 0; }
      .jx-sp { flex: 1; }
      .jx-h { font-weight: var(--jx-weight-bold); margin: 0; font-size: var(--jx-text-md); }
      .jx-h--lg { font-size: var(--jx-text-lg); }
      .jx-mono { font-family: var(--jx-font-mono); font-variant-numeric: tabular-nums; }
      .jx-muted { color: var(--text-muted); }
      .jx-sm { font-size: var(--jx-text-sm); }
      .jx-l { font-size: var(--jx-text-xs); color: var(--text-muted); font-weight: var(--jx-weight-semibold); }
      .jx-row { display: flex; align-items: center; gap: var(--jx-space-2); }
      .jx-row--top { align-items: flex-start; }
      .jx-grow { flex: 1; }
      .jx-chips { display: flex; flex-wrap: wrap; gap: var(--jx-space-2); }
      .jx-chip {
        display: inline-flex; align-items: center; min-height: 36px; padding: 0 var(--jx-space-3);
        border-radius: var(--jx-radius-full); border: 1px solid var(--border-strong); background: var(--surface);
        color: var(--text); font: var(--jx-weight-medium) var(--jx-text-sm) var(--jx-font-body); cursor: pointer; text-decoration: none;
      }
      .jx-chip:disabled { opacity: 0.5; cursor: default; }
      .jx-chip--on { background: var(--text); color: var(--text-inverse); border-color: var(--text); }
      .jx-chip:focus-visible, .jx-bt:focus-visible, .jx-in:focus-visible, .jx-link:focus-visible { outline: none; box-shadow: var(--focus-ring); }
      .jx-modo {
        display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--jx-space-3);
        padding: var(--jx-space-3) var(--jx-space-4); background: var(--brand-wash); border: 1px solid var(--brand-wash-border);
        border-radius: var(--jx-radius-lg); font-size: var(--jx-text-sm);
      }
      .jx-inline { display: flex; flex-direction: column; gap: var(--jx-space-1); }
      .jx-field { display: flex; flex-direction: column; gap: var(--jx-space-1); }
      .jx-in {
        min-height: 44px; border: 1px solid var(--border-strong); border-radius: var(--jx-radius-md);
        padding: 0 var(--jx-space-3); background: var(--surface); color: var(--text); font: inherit; width: 100%;
      }
      .jx-in--ro { display: flex; align-items: center; background: var(--surface-sunken); border-color: var(--border); }
      .jx-bt {
        display: inline-flex; align-items: center; justify-content: center; gap: var(--jx-space-2);
        min-height: 44px; padding: 0 var(--jx-space-4); border-radius: var(--jx-radius-md);
        border: 1px solid var(--text); background: var(--surface); color: var(--text);
        font: var(--jx-weight-semibold) var(--jx-text-sm) var(--jx-font-body); cursor: pointer; text-decoration: none;
      }
      .jx-bt:disabled { opacity: 0.55; cursor: default; }
      .jx-bt--p { background: var(--brand); border-color: var(--brand); color: var(--brand-contrast); }
      .jx-bt--g { border-color: var(--border-strong); padding: 0 var(--jx-space-3); }
      .jx-zp__corpo { display: flex; flex-wrap: wrap; gap: var(--jx-space-4); }
      .jx-zp__mapa { flex: 2.2 1 560px; min-height: 620px; min-width: 0; }
      .jx-zp__mapa jx-torre-map { min-height: 620px; }
      .jx-zp__lado { flex: 1 1 360px; min-width: 0; display: flex; flex-direction: column; gap: var(--jx-space-4); }
      .jx-box {
        display: flex; flex-direction: column; gap: var(--jx-space-3); padding: var(--jx-space-4);
        background: var(--surface); border: 1px solid var(--border); border-radius: var(--jx-radius-lg);
      }
      .jx-legenda, .jx-sim {
        position: absolute; left: var(--jx-space-3); z-index: 500; background: var(--surface);
        border: 1px solid var(--border); border-radius: var(--jx-radius-md); padding: var(--jx-space-2) var(--jx-space-3);
        font-size: var(--jx-text-sm);
      }
      .jx-legenda { top: var(--jx-space-3); }
      .jx-sim { bottom: var(--jx-space-3); max-width: 340px; display: flex; flex-direction: column; gap: var(--jx-space-2); padding: var(--jx-space-3); }
      .jx-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--brand); flex: none; }
      .jx-faixa { position: relative; height: 14px; background: var(--surface-sunken); border-radius: var(--jx-radius-full); }
      .jx-faixa__fill { position: absolute; left: 0; top: 0; bottom: 0; background: var(--text); border-radius: var(--jx-radius-full); }
      .jx-faixa__piso { position: absolute; top: -4px; bottom: -4px; border-left: 3px solid var(--brand); }
      .jx-erro { color: var(--error); margin: 0; }
      .jx-ok { color: var(--success); margin: 0; }
      .jx-aviso { color: var(--warning-text); }
      .jx-link { background: none; border: 0; padding: var(--jx-space-1) 0; color: var(--text); text-decoration: underline; cursor: pointer; text-align: left; font: inherit; }
      .jx-sk { height: 40px; border-radius: var(--jx-radius-sm); background: var(--surface-sunken); }
    `,
  ],
})
export class AdminZonasPisosPage implements OnInit {
  private readonly api = inject(AdminZonasService);
  private readonly areaApi = inject(AdminAreaConfigService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  protected readonly maskBrl = maskBrl;
  protected readonly zonas = signal<Zona[]>([]);
  protected readonly cobertura = signal<ZonaCobertura[]>([]);
  protected readonly carregado = signal(false);
  protected readonly selId = signal<number | null>(null);
  protected readonly precos = signal<ZonaPrecos | null>(null);
  protected readonly sim = signal<ZonaSimulacao | null>(null);
  protected readonly timeoutOferta = signal<number | null>(null);

  protected readonly nome = signal('');
  protected readonly piso = signal('');
  protected readonly simPiso = signal('');
  protected readonly salvando = signal(false);
  protected readonly erro = signal<string | null>(null);
  protected readonly ok = signal<string | null>(null);

  protected readonly ferramenta = signal<Ferramenta>('selecionar');
  protected readonly linha = signal<[number, number][]>([]);
  protected readonly nomeA = signal('');
  protected readonly nomeB = signal('');
  protected readonly juntarA = signal<number | null>(null);
  protected readonly juntarB = signal<number | null>(null);
  protected readonly nomeJunta = signal('');

  protected readonly zonasAtivas = computed(() => this.zonas().filter((z) => !z.archived_at));
  protected readonly arquivadas = computed(() => this.zonas().filter((z) => !!z.archived_at));
  protected readonly sel = computed(() => this.zonas().find((z) => z.id === this.selId()) ?? null);

  protected readonly zonasMapa = computed<MapaZona[]>(() => {
    const lista = this.sel()?.archived_at ? [...this.zonasAtivas(), this.sel()!] : this.zonasAtivas();
    return lista.map((z) => {
      const n = this.cov(z.id).total;
      const marcada =
        z.id === this.selId() || z.id === this.juntarA() || z.id === this.juntarB();
      return {
        id: z.id,
        nome: z.name,
        boundary: z.boundary as MapaZona['boundary'],
        rotulo: `${z.name}, ${n}`,
        alerta: n === 0 && !marcada,
        selecionada: marcada,
      };
    });
  });

  protected readonly mudou = computed(() => {
    const z = this.sel();
    if (!z) return false;
    return this.nome().trim() !== z.name || this.pisoCents() !== (z.piso_cents ?? 0);
  });

  private pisoCents(): number {
    return Math.round(parseBrl(this.piso()) * 100);
  }

  async ngOnInit(): Promise<void> {
    await this.carregar();
    const q = Number(this.route.snapshot.queryParamMap.get('zona'));
    if (q && this.zonas().some((z) => z.id === q)) await this.selecionar(q);
    this.areaApi
      .get()
      .then((a) => this.timeoutOferta.set((a.config as { timeout_oferta_s?: number }).timeout_oferta_s ?? null))
      .catch(() => undefined);
  }

  protected cov(id: number): { total: number; online: number } {
    const c = this.cobertura().find((x) => x.zona_id === id);
    return { total: c?.total ?? 0, online: c?.online ?? 0 };
  }

  protected fmt(c: number): string {
    return formatCents(c);
  }

  protected nomeDe(id: number): string {
    return this.zonas().find((z) => z.id === id)?.name ?? '';
  }

  protected nomes(lista: { nome: string }[]): string {
    const n = lista.map((x) => x.nome.split(' ')[0]);
    return n.length > 6 ? `${n.slice(0, 6).join(', ')} e mais ${n.length - 6}` : n.join(', ');
  }

  protected posMediana(p: ZonaPrecos): number {
    const span = (p.maior_cents ?? 0) - (p.menor_cents ?? 0);
    if (!span) return 50;
    return Math.round((((p.mediana_cents ?? 0) - (p.menor_cents ?? 0)) / span) * 100);
  }

  protected posPiso(p: ZonaPrecos): number {
    const min = Math.min(p.menor_cents ?? 0, p.piso_cents ?? 0);
    const max = Math.max(p.maior_cents ?? 0, p.piso_cents ?? 0);
    if (max === min) return 0;
    return Math.round((((p.piso_cents ?? 0) - min) / (max - min)) * 100);
  }

  protected usar(f: Ferramenta): void {
    this.ferramenta.set(f);
    this.linha.set([]);
    this.juntarA.set(f === 'juntar' ? this.selId() : null);
    this.juntarB.set(null);
    this.erro.set(null);
    if (f === 'dividir' && this.sel()) {
      this.nomeA.set(this.sel()!.name);
      this.nomeB.set(`${this.sel()!.name} 2`);
    }
    if (f === 'juntar') this.nomeJunta.set(this.sel()?.name ?? '');
  }

  protected clicarZona(id: number): void {
    if (this.ferramenta() === 'juntar') {
      if (!this.juntarA() || this.juntarA() === id) this.juntarA.set(id);
      else this.juntarB.set(id);
      if (!this.nomeJunta()) this.nomeJunta.set(this.nomeDe(this.juntarA()!));
      return;
    }
    if (this.ferramenta() === 'dividir') return;
    void this.selecionar(id);
  }

  protected clicarMapa(pt: [number, number]): void {
    if (this.ferramenta() === 'dividir') this.linha.update((l) => [...l, pt]);
  }

  protected async selecionar(id: number): Promise<void> {
    this.selId.set(id);
    const z = this.sel();
    this.nome.set(z?.name ?? '');
    this.piso.set(z?.piso_cents ? maskBrl(String(z.piso_cents)) : '');
    this.simPiso.set(maskBrl(String((z?.piso_cents ?? 500) + 200)));
    this.sim.set(null);
    this.precos.set(null);
    this.ok.set(null);
    void this.router.navigate([], { queryParams: { zona: id }, replaceUrl: true });
    try {
      this.precos.set(await this.api.precos(id));
    } catch {
      this.precos.set(null);
    }
  }

  protected async simular(): Promise<void> {
    const z = this.sel();
    const cents = Math.round(parseBrl(this.simPiso()) * 100);
    if (!z || !cents) return;
    try {
      this.sim.set(await this.api.simular(z.id, cents));
    } catch (e) {
      this.erro.set(erroMsg(e, 'Não deu para simular agora.'));
    }
  }

  protected async salvar(z: Zona): Promise<void> {
    this.salvando.set(true);
    this.erro.set(null);
    try {
      if (this.nome().trim() && this.nome().trim() !== z.name) {
        await this.api.update(z.id, { name: this.nome().trim() });
      }
      if (this.pisoCents() !== (z.piso_cents ?? 0)) {
        await this.api.setPiso(z.id, this.pisoCents());
      }
      await this.carregar();
      await this.selecionar(z.id);
      this.ok.set('Zona salva.');
    } catch (e) {
      this.erro.set(erroMsg(e, 'Não foi possível salvar a zona.'));
    } finally {
      this.salvando.set(false);
    }
  }

  protected async arquivar(z: Zona): Promise<void> {
    this.salvando.set(true);
    try {
      await this.api.arquivar(z.id, !z.archived_at);
      await this.carregar();
      this.ok.set(z.archived_at ? `${z.name} voltou ao mapa.` : `${z.name} arquivada.`);
    } catch (e) {
      this.erro.set(erroMsg(e, 'Não foi possível arquivar.'));
    } finally {
      this.salvando.set(false);
    }
  }

  protected async dividir(): Promise<void> {
    const z = this.sel();
    if (!z) return;
    this.salvando.set(true);
    this.erro.set(null);
    try {
      const [a, b] = await this.api.dividir(z.id, this.linha(), this.nomeA().trim(), this.nomeB().trim());
      this.usar('selecionar');
      await this.carregar();
      await this.selecionar(a.id);
      this.ok.set(`${a.name} e ${b.name} criadas. Quem atendia a zona atende as duas, pelo mesmo preço.`);
    } catch (e) {
      this.erro.set(erroMsg(e, 'Não foi possível dividir. A linha precisa atravessar a zona uma vez.'));
    } finally {
      this.salvando.set(false);
    }
  }

  protected async juntar(): Promise<void> {
    const a = this.juntarA();
    const b = this.juntarB();
    if (!a || !b) return;
    this.salvando.set(true);
    this.erro.set(null);
    try {
      const z = await this.api.juntar(a, b, this.nomeJunta().trim() || null);
      this.usar('selecionar');
      await this.carregar();
      await this.selecionar(z.id);
      this.ok.set(`Zonas unidas em ${z.name}. Entregadores, equipes e entregas passaram para ela.`);
    } catch (e) {
      this.erro.set(erroMsg(e, 'Não foi possível juntar as zonas.'));
    } finally {
      this.salvando.set(false);
    }
  }

  private async carregar(): Promise<void> {
    try {
      const [zonas, cob] = await Promise.all([this.api.list(), this.api.cobertura()]);
      this.zonas.set(zonas);
      this.cobertura.set(cob);
    } catch {
      this.erro.set('Não foi possível carregar as zonas.');
    } finally {
      this.carregado.set(true);
    }
  }
}
