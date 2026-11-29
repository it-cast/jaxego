import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { DotsLoaderComponent } from '@jaxego/shared/components';
import { CoberturaPrecosService, ZonaItem } from './cobertura-precos.service';
import { ZonaMapComponent, type ZonaMapItem } from './zona-map.component';
import { EntregadorV4Service, brl, type PriceSimulation } from '../v4/v4.service';

interface ZonaRow extends ZonaItem {
  /** Preço que aparece no seletor (centavos); só vai ao servidor em "Salvar preços". */
  draft: number;
  original: number;
  median: number | null;
  toggling: boolean;
  floorError: string | null;
}

const STEP = 50; // R$ 0,50

/**
 * Meus preços (wireframe v4 E-Precos): mapa com as zonas, preço por zona com − e +, e o
 * simulador de posição na ordem de preço ("A R$ 7,00 você seria o 3º"). "Atender" liga a
 * zona. O piso da área é validado pelo servidor (422 cita o valor). Preço por faixa de km
 * continua na tabela de frete do cadastro; aqui é só por zona.
 */
@Component({
  selector: 'jx-cobertura-precos',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonContent, RouterLink, DotsLoaderComponent, ZonaMapComponent],
  template: `
    <ion-content>
      <div class="v4-screen">
        <div class="v4-row">
          <a class="v4-btn v4-btn--ghost" routerLink="/entregador/inicio">Voltar</a>
          <span class="v4-col v4-col--tight">
            <h1 class="v4-h1">Meus preços</h1>
            <span class="v4-sm v4-muted">Você decide quanto cobra em cada zona</span>
          </span>
        </div>

        @if (loading()) {
          <jx-dots-loader />
        } @else if (error()) {
          <p class="v4-note v4-note--error" role="alert">Não foi possível carregar as zonas. Tente de novo.</p>
        } @else if (zones().length === 0) {
          <p class="v4-note">Nenhuma zona cadastrada na sua área ainda.</p>
        } @else {
          @if (overviewZones().length) {
            <section class="v4-card v4-card--flush jx-precos__map" aria-label="Mapa das suas zonas">
              <jx-zona-map [zones]="overviewZones()" ariaLabel="Mapa das suas zonas de cobertura" />
            </section>
          }

          <div class="v4-card v4-card--flush">
            @for (z of zones(); track z.zona_id) {
              <div class="v4-item jx-precos__row" [class.is-off]="!z.ativo">
                <span class="v4-col v4-col--tight v4-grow">
                  <span class="v4-title" [class.v4-muted]="!z.ativo">{{ z.zona_nome }}</span>
                  @if (z.ativo) {
                    <span class="v4-sm v4-muted">
                      @if (z.median !== null) { mediana da zona <span class="v4-mono">{{ brl(z.median) }}</span> }
                      @else if (z.team_preco_cents !== null) { padrão da equipe <span class="v4-mono">{{ brl(z.team_preco_cents) }}</span> }
                      @else { sem preço de referência }
                    </span>
                  } @else {
                    <span class="v4-sm v4-muted">você não atende esta zona</span>
                  }
                  @if (z.floorError) {<span class="v4-err" role="alert">{{ z.floorError }}</span>}
                </span>
                @if (z.ativo) {
                  <button type="button" class="v4-btn v4-btn--square" [attr.aria-label]="'Diminuir preço de ' + z.zona_nome" (click)="step(z, -1)">−</button>
                  <span class="v4-mono v4-title jx-precos__price" [class.is-changed]="z.draft !== z.original">{{ brl(z.draft) }}</span>
                  <button type="button" class="v4-btn v4-btn--square" [attr.aria-label]="'Aumentar preço de ' + z.zona_nome" (click)="step(z, 1)">+</button>
                } @else {
                  <button type="button" class="v4-btn" [disabled]="z.toggling" (click)="toggle(z)">Atender</button>
                }
              </div>
            }
          </div>

          @if (selected(); as z) {
            <div class="v4-note" role="status" aria-live="polite">
              <span class="v4-title">Simulador</span>
              @if (sim(); as s) {
                <span class="v4-sm">
                  Com <span class="v4-mono v4-title">{{ brl(z.draft) }}</span> na {{ z.zona_nome }} você é o
                  <span class="v4-mono v4-title">{{ s.position }}º de {{ s.total }}</span> na ordem de preço.
                  Nos últimos 7 dias recebeu {{ s.offers_7d }} {{ s.offers_7d === 1 ? 'oferta' : 'ofertas' }} lá.
                </span>
                @if (s.cheaper) {
                  <span class="v4-sm v4-muted">
                    A <span class="v4-mono">{{ brl(s.cheaper.preco_cents) }}</span> você seria o {{ s.cheaper.position }}º.
                    A ordem das ofertas também pesa favoritos e score.
                  </span>
                } @else {
                  <span class="v4-sm v4-muted">A ordem das ofertas também pesa favoritos e score.</span>
                }
              } @else {
                <span class="v4-sm v4-muted">Mexa no preço de uma zona para ver onde você ficaria.</span>
              }
            </div>
          }

          @if (saveError()) {<p class="v4-err" role="alert">{{ saveError() }}</p>}
          @if (saved()) {<p class="v4-gain v4-sm" role="status">Preços salvos.</p>}
          <button type="button" class="v4-btn v4-btn--primary v4-btn--xl" [disabled]="!dirty() || saving()" (click)="save()">
            {{ saving() ? 'Salvando…' : 'Salvar preços' }}
          </button>
        }
      </div>
    </ion-content>
  `,
  styles: [
    `
      .jx-precos__map { height: 200px; overflow: hidden; }
      .jx-precos__row.is-off { opacity: 0.85; }
      .jx-precos__price { min-width: 84px; text-align: center; }
      .jx-precos__price.is-changed { color: var(--brand); }
    `,
  ],
})
export class CoberturaPrecosPage implements OnInit, OnDestroy {
  private readonly svc = inject(CoberturaPrecosService);
  private readonly v4 = inject(EntregadorV4Service);
  private readonly auth = inject(AuthService);
  protected readonly brl = brl;

  private get courierId(): number {
    return this.auth.me()?.courier_id ?? 0;
  }

  protected readonly loading = signal(true);
  protected readonly error = signal(false);
  protected readonly saving = signal(false);
  protected readonly saved = signal(false);
  protected readonly saveError = signal<string | null>(null);
  protected readonly zones = signal<ZonaRow[]>([]);
  protected readonly selectedId = signal<number | null>(null);
  protected readonly sim = signal<PriceSimulation | null>(null);
  private timer: ReturnType<typeof setTimeout> | null = null;

  protected readonly selected = computed(() => this.zones().find((z) => z.zona_id === this.selectedId()) ?? this.zones().find((z) => z.ativo) ?? null);
  protected readonly dirty = computed(() => this.zones().some((z) => z.ativo && z.draft !== z.original));
  protected readonly overviewZones = computed<ZonaMapItem[]>(() =>
    this.zones()
      .filter((z) => z.boundary)
      .map((z) => ({ name: z.zona_nome, boundary: z.boundary, active: z.ativo })),
  );

  async ngOnInit(): Promise<void> {
    try {
      const items = await this.svc.listZonas(this.courierId);
      const rows = items.map<ZonaRow>((z) => {
        const base = z.courier_preco_cents ?? z.team_preco_cents ?? 0;
        return { ...z, draft: base, original: base, median: null, toggling: false, floorError: null };
      });
      this.zones.set(rows);
      void this.loadMedians(rows);
      const first = rows.find((r) => r.ativo);
      if (first) this.simulate(first, 0);
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  ngOnDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  private async loadMedians(rows: ZonaRow[]): Promise<void> {
    await Promise.all(
      rows
        .filter((r) => r.ativo)
        .map(async (r) => {
          const s = await this.v4.simulate(this.courierId, r.zona_id, r.draft);
          if (s?.median_cents != null) this.patch(r.zona_id, { median: s.median_cents });
        }),
    );
  }

  private patch(id: number, p: Partial<ZonaRow>): void {
    this.zones.update((rows) => rows.map((r) => (r.zona_id === id ? { ...r, ...p } : r)));
  }

  protected step(z: ZonaRow, dir: 1 | -1): void {
    const next = Math.max(0, z.draft + dir * STEP);
    this.patch(z.zona_id, { draft: next, floorError: null });
    this.saved.set(false);
    this.selectedId.set(z.zona_id);
    this.simulate({ ...z, draft: next }, 250);
  }

  private simulate(z: ZonaRow, delayMs: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.selectedId.set(z.zona_id);
    this.timer = setTimeout(async () => {
      this.sim.set(await this.v4.simulate(this.courierId, z.zona_id, z.draft));
    }, delayMs);
  }

  protected async toggle(z: ZonaRow): Promise<void> {
    this.patch(z.zona_id, { ativo: true, toggling: true });
    try {
      await this.svc.patchZona(this.courierId, z.zona_id, { ativo: true });
      this.patch(z.zona_id, { toggling: false });
      this.simulate({ ...z, ativo: true }, 0);
    } catch {
      this.patch(z.zona_id, { ativo: false, toggling: false });
    }
  }

  protected async save(): Promise<void> {
    this.saving.set(true);
    this.saveError.set(null);
    this.saved.set(false);
    let failed = false;
    for (const z of this.zones().filter((r) => r.ativo && r.draft !== r.original)) {
      try {
        await this.svc.patchZona(this.courierId, z.zona_id, { preco_cents: z.draft });
        this.patch(z.zona_id, { original: z.draft, courier_preco_cents: z.draft });
      } catch (err) {
        failed = true;
        const e = err as { status?: number; error?: { detail?: unknown } };
        const detail = typeof e.error?.detail === 'string' ? e.error.detail : null;
        this.patch(z.zona_id, {
          floorError: e.status === 422 ? (detail ?? 'Preço abaixo do piso da área.') : 'Não deu para salvar este preço.',
        });
      }
    }
    this.saving.set(false);
    if (failed) this.saveError.set('Alguns preços não foram salvos. Veja os avisos nas zonas.');
    else this.saved.set(true);
  }
}
