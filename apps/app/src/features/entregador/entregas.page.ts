import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { DotsLoaderComponent } from '@jaxego/shared/components';
import { deliveryStateLabel } from '@jaxego/shared/util/delivery-format';
import { ErrorStateComponent } from '@jaxego/shared/state';
import { CourierDelivery, EntregadorService } from './entregador.service';
import {
  brl,
  hhmm,
  km,
  whenShort,
  EntregadorV4Service,
  type RunItem,
  type RunsOut,
  type RunsPeriod,
} from './v4/v4.service';

const PERIOD_LABEL: Record<RunsPeriod, string> = { today: 'Hoje', week: 'Semana', month: 'Mês' };

/**
 * Corridas (wireframe v4 E-Corridas.html): a corrida em andamento no topo com a linha
 * de etapas, filtro Hoje / Semana / Mês / Com retorno, total do período e a lista com
 * loja, bairro, situação e quanto rendeu. Toque abre o detalhe.
 */
@Component({
  selector: 'jx-entregador-entregas',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonContent, ErrorStateComponent, DotsLoaderComponent],
  template: `
    <ion-content>
      <div class="v4-screen">
        <div class="v4-row">
          <h1 class="v4-h1 v4-grow">Corridas</h1>
          <button type="button" class="v4-btn v4-btn--ghost" [attr.aria-expanded]="searching()" (click)="toggleSearch()">
            {{ searching() ? 'Fechar' : 'Buscar' }}
          </button>
        </div>
        @if (searching()) {
          <input
            class="v4-input"
            type="search"
            placeholder="Loja, bairro ou número da corrida"
            aria-label="Buscar corrida"
            [value]="query()"
            (input)="onQuery($any($event.target).value)"
          />
        }

        @for (d of actives(); track d.id) {
          <button type="button" class="v4-card v4-card--strong jx-runs__active" (click)="goActive(d.id)">
            <span class="v4-row">
              <span class="v4-title v4-grow">Em andamento <span class="v4-mono">#{{ d.id }}</span></span>
              @if (d.price_cents) {
                <span class="v4-mono v4-title v4-gain">{{ brl(d.price_cents, { sign: true }) }}</span>
              }
            </span>
            <ol class="v4-line" aria-label="Etapas da corrida">
              <li class="is-done">Aceita</li>
              <li [class.is-now]="d.state === 'ACEITA'" [class.is-done]="d.state !== 'ACEITA'">Coleta</li>
              <li [class.is-now]="d.state === 'COLETADA'">A caminho</li>
              <li>Entrega</li>
            </ol>
            <span class="v4-sm v4-muted">
              {{ d.merchant_trade_name ?? 'Loja' }}@if (d.dropoff_neighborhood_name) { para {{ d.dropoff_neighborhood_name }}}. Toque para voltar à corrida.
            </span>
          </button>
        }

        <div class="v4-row jx-runs__chips" role="group" aria-label="Período">
          @for (p of periods; track p) {
            <button type="button" class="v4-chip" [class.v4-chip--on]="period() === p" [attr.aria-pressed]="period() === p" (click)="setPeriod(p)">
              {{ periodLabel[p] }}
            </button>
          }
          <span class="v4-spacer"></span>
          <button type="button" class="v4-chip" [class.v4-chip--on]="withReturn()" [attr.aria-pressed]="withReturn()" (click)="toggleReturn()">
            Com retorno
          </button>
        </div>

        @if (loading()) {
          <jx-dots-loader />
        } @else if (error()) {
          <jx-error-state message="Não foi possível carregar suas corridas." (retry)="reload()" />
        } @else {
          @if (runs(); as r) {
            <div class="v4-row v4-sm">
              <span class="v4-muted">{{ periodLabel[period()] }}</span>
              <span class="v4-mono v4-title">{{ r.count }} corrida{{ r.count === 1 ? '' : 's' }}</span>
              <span class="v4-spacer"></span>
              <span class="v4-mono v4-title v4-gain">{{ brl(r.earnings_cents, { sign: true }) }}</span>
            </div>

            @for (it of r.items; track it.id) {
              <button type="button" class="v4-list-row" (click)="open(it)">
                <span class="v4-col v4-col--tight v4-grow">
                  <span><span class="v4-mono">#{{ it.id }}</span> {{ it.merchant_trade_name ?? 'Loja' }}@if (it.neighborhood_name) {, {{ it.neighborhood_name }}}</span>
                  <span class="v4-sm v4-muted"><span class="v4-dot" [class]="dotClass(it)" aria-hidden="true"></span>{{ statusLine(it) }}</span>
                </span>
                <span class="v4-mono v4-title" [class.v4-gain]="it.earned_cents > 0">{{ brl(it.earned_cents, { sign: true }) }}</span>
              </button>
            } @empty {
              <p class="v4-sm v4-muted">
                @if (query()) {
                  Nenhuma corrida encontrada para "{{ query() }}".
                } @else {
                  Nenhuma corrida {{ emptyPeriod() }}. Fique online na aba Rua para receber ofertas.
                }
              </p>
            }
          }
        }
      </div>

      @if (selected(); as d) {
        <div class="jx-detail-backdrop" role="presentation" (click)="closeDetail()" (keyup.escape)="closeDetail()"></div>
        <div class="jx-detail v4-sheet" role="dialog" aria-modal="true" aria-labelledby="jx-run-title">
          <div class="v4-row">
            <span class="v4-col v4-col--tight v4-grow">
              <span class="v4-sm v4-muted">{{ stateLabel(d.state) }}</span>
              <h2 class="v4-h1" id="jx-run-title">Corrida <span class="v4-mono">#{{ d.id }}</span></h2>
            </span>
            <span class="v4-big" [class.v4-gain]="(d.price_cents ?? 0) > 0">{{ brl(d.price_cents ?? d.fee_cents) }}</span>
          </div>
          <ol class="v4-vline" aria-label="Trajeto">
            <li class="is-done">
              <span class="v4-title">A&nbsp; {{ d.merchant_trade_name ?? 'Coleta' }}</span><br />
              <span class="v4-sm v4-muted">{{ d.pickup_address }}</span>
            </li>
            <li [class.is-done]="d.state === 'FINALIZADA' || d.state === 'ENTREGUE'">
              <span class="v4-title">B&nbsp; {{ d.dropoff_address ?? d.dropoff_neighborhood_name ?? 'Entrega' }}@if (d.dropoff_number) {, {{ d.dropoff_number }}}</span><br />
              <span class="v4-sm v4-muted">{{ d.dropoff_neighborhood_name }}@if (d.distance_m) { · {{ km(d.distance_m) }}}</span>
            </li>
          </ol>
          <div class="v4-row v4-row--wrap">
            @if (d.recipient_name) {<span class="v4-chip">Para {{ d.recipient_name }}</span>}
            @if (d.items_description) {<span class="v4-chip">{{ d.items_description }} (x{{ d.items_quantity }})</span>}
            @if (d.receipt_method) {<span class="v4-chip">{{ receiptLabel(d.receipt_method) }}</span>}
            @if (d.created_at) {<span class="v4-chip">{{ whenShort(d.created_at) }}</span>}
          </div>
          @if (d.notes) {
            <div class="v4-note"><span class="v4-sm">Recado: {{ d.notes }}</span></div>
          }
          <button type="button" class="v4-btn v4-btn--block" (click)="closeDetail()">Fechar</button>
        </div>
      }
    </ion-content>
  `,
  styles: [
    `
      .jx-runs__active { text-align: left; font: inherit; color: var(--text); cursor: pointer; width: 100%; }
      .jx-runs__chips { gap: var(--jx-space-2); overflow-x: auto; }
      .jx-detail-backdrop { position: fixed; inset: 0; z-index: 1500; background: var(--surface-overlay); }
      .jx-detail {
        position: fixed; left: 0; right: 0; bottom: 0; z-index: 1600; margin: 0 auto; max-width: 480px;
        max-height: 85dvh; overflow-y: auto; padding-bottom: calc(var(--jx-space-4) + env(safe-area-inset-bottom, 0px));
      }
    `,
  ],
})
export class EntregadorEntregasPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly svc = inject(EntregadorService);
  private readonly v4 = inject(EntregadorV4Service);
  private readonly router = inject(Router);

  protected readonly periods: RunsPeriod[] = ['today', 'week', 'month'];
  protected readonly periodLabel = PERIOD_LABEL;
  protected readonly period = signal<RunsPeriod>('today');
  protected readonly withReturn = signal(false);
  protected readonly searching = signal(false);
  protected readonly query = signal('');
  protected readonly runs = signal<RunsOut | null>(null);
  protected readonly actives = signal<CourierDelivery[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal(false);
  protected readonly selected = signal<CourierDelivery | null>(null);
  private queryTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly brl = brl;
  protected readonly km = km;
  protected readonly whenShort = whenShort;
  protected readonly stateLabel = deliveryStateLabel;
  protected readonly emptyPeriod = computed(() =>
    ({ today: 'hoje', week: 'nesta semana', month: 'neste mês' })[this.period()],
  );

  private get courierId(): number | null {
    return this.auth.me()?.courier_id ?? null;
  }

  async ngOnInit(): Promise<void> {
    await this.auth.loadMe();
    const id = this.courierId;
    if (id) this.actives.set(await this.svc.activeDeliveries(id).catch(() => []));
    await this.reload();
  }

  protected async reload(): Promise<void> {
    const id = this.courierId;
    if (!id) {
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    this.error.set(false);
    const res = await this.v4.runs(id, this.period(), { withReturn: this.withReturn(), q: this.query().trim() || undefined });
    if (res) this.runs.set(res);
    else this.error.set(true);
    this.loading.set(false);
  }

  protected setPeriod(p: RunsPeriod): void {
    this.period.set(p);
    void this.reload();
  }

  protected toggleReturn(): void {
    this.withReturn.update((v) => !v);
    void this.reload();
  }

  protected toggleSearch(): void {
    this.searching.update((v) => !v);
    if (!this.searching() && this.query()) {
      this.query.set('');
      void this.reload();
    }
  }

  protected onQuery(value: string): void {
    this.query.set(value);
    if (this.queryTimer) clearTimeout(this.queryTimer);
    this.queryTimer = setTimeout(() => void this.reload(), 350);
  }

  protected dotClass(it: RunItem): string {
    if (it.state === 'CANCELADA') return 'v4-dot v4-dot--empty';
    if (it.state === 'RECUSADA_NO_DESTINO') return 'v4-dot v4-dot--err';
    if (it.state === 'ACEITA' || it.state === 'COLETADA') return 'v4-dot v4-dot--warn';
    return 'v4-dot v4-dot--ok';
  }

  protected statusLine(it: RunItem): string {
    const dist = it.distance_m ? `, ${km(it.distance_m)}` : '';
    switch (it.state) {
      case 'ENTREGUE':
      case 'FINALIZADA':
        return `entregue ${hhmm(it.at)}${dist}`;
      case 'RECUSADA_NO_DESTINO':
        return 'cliente ausente, retorno pago';
      case 'CANCELADA': {
        const who = it.cancel_actor_type === 'merchant' ? 'pela loja' : it.cancel_actor_type === 'courier' ? 'por você' : '';
        return `cancelada ${who} ${it.collected ? 'depois' : 'antes'} da coleta`.replace('  ', ' ');
      }
      case 'ACEITA':
        return 'aceita, a caminho da coleta';
      case 'COLETADA':
        return 'coletada, a caminho do cliente';
      default:
        return deliveryStateLabel(it.state).toLowerCase();
    }
  }

  protected async open(it: RunItem): Promise<void> {
    if (it.state === 'ACEITA' || it.state === 'COLETADA') {
      this.goActive(it.id);
      return;
    }
    const id = this.courierId;
    if (!id) return;
    try {
      this.selected.set(await this.svc.getDelivery(id, it.id));
    } catch {
      /* sem detalhe: a linha já mostra o essencial */
    }
  }

  protected closeDetail(): void {
    this.selected.set(null);
  }

  protected goActive(deliveryId: number): void {
    void this.router.navigate(['/entregador/entrega-ativa'], { queryParams: { deliveryId } });
  }

  protected receiptLabel(method: string): string {
    const map: Record<string, string> = {
      dinheiro: 'Cliente pagou em dinheiro',
      maquina_loja: 'Máquina da loja',
      aplicativo: 'Aplicativo',
      ja_pago: 'Já pago',
    };
    return map[method] ?? method;
  }
}
