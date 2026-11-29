import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  Output,
  computed,
  signal,
} from '@angular/core';
import { WarnBannerComponent, ErrorStateComponent } from '@jaxego/shared/state';
import { formatBrl } from '@jaxego/shared/util/money';
import { OfferTimerComponent } from './offer-timer.component';
import type { OfferOut, OfferResult } from './offer.models';
import { brl, km, type OfferContext } from '../v4/v4.service';

/**
 * jx-offer-sheet — the offer bottom-sheet (tela 05, PEÇA CENTRAL — F-05/RN-013).
 * `role="dialog"` + focus trap; Esc does NOT close (the offer demands an explicit
 * decision — declining is the exit). Shows: store + cosmetic timer, pickup (full
 * address — store's own), destination (ONLY neighborhood + distance — RN-013,
 * NEVER street/number/recipient), the run value (mono brand), Accept/Decline, and
 * the terminal states (won / lost-the-race E3 / expired / network error).
 *
 * No swipe-to-accept (gesture-touch: an accidental accept costs the race); Accept
 * is a deliberate ~52px button. Tokens only — no hex (Gate 2).
 */
@Component({
  selector: 'jx-offer-sheet',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OfferTimerComponent, WarnBannerComponent, ErrorStateComponent],
  template: `
    @if (offerData(); as o) {
    <div class="jx-offer-overlay jx-offer-v4" role="presentation">
    <div
      class="jx-offer-v4__dialog"
      role="dialog"
      aria-modal="true"
      [attr.aria-labelledby]="'offer-title-' + o.delivery_id"
    >
      <div class="v4-dark jx-offer-v4__top">
        <span class="v4-sm v4-muted" [id]="'offer-title-' + o.delivery_id">Nova corrida, oferta só para você</span>
        <jx-offer-timer variant="big" [ttlTotalS]="o.ttl_total_s" [ttlRemainingS]="o.ttl_remaining_s" />
      </div>

      <div class="v4-sheet jx-offer-v4__sheet">
        @if (resultState() === null) {
          <div class="v4-row v4-row--end">
            <span class="v4-col v4-col--tight v4-grow">
              <span class="v4-sm v4-muted">Seu frete, pelo seu preço da zona</span>
              <span class="v4-huge v4-gain">{{ value() }}</span>
            </span>
            @if (ctx(); as c) {
              <span class="v4-col v4-col--tight v4-right">
                @if (c.per_km_cents) {
                  <span class="v4-mono v4-title">{{ brl(c.per_km_cents) }} por km</span>
                }
                @if (c.total_m) {
                  <span class="v4-sm v4-muted">{{ km(c.total_m) }} no total</span>
                }
              </span>
            }
          </div>

          <ol class="v4-vline" aria-label="Trajeto">
            <li class="is-done">
              <span class="v4-title">A&nbsp; {{ o.loja_nome }}</span><br />
              <span class="v4-sm v4-muted">
                @if (ctx()?.to_pickup_m !== null && ctx()?.to_pickup_m !== undefined) {
                  Coleta a {{ km(ctx()!.to_pickup_m) }} de você@if (o.pickup_neighborhood) {, {{ o.pickup_neighborhood }}}
                } @else {
                  {{ o.pickup_address }}
                }
              </span>
            </li>
            <li>
              <span class="v4-title">B&nbsp; {{ dropoffLine() }}</span><br />
              <span class="v4-sm v4-muted">{{ o.dropoff_neighborhood }}@if (o.distance_m) {, {{ km(o.distance_m) }} depois da coleta}</span>
            </li>
          </ol>

          <div class="v4-row v4-row--wrap">
            <span class="v4-chip">{{ receiptText() }}</span>
            @if (o.eta_s) {
              <span class="v4-chip">cerca de {{ etaMin() }} min</span>
            }
          </div>

          @if (ctx()?.fits_route; as f) {
            <div class="v4-note">
              <span class="v4-title">Encaixa na sua rota</span>
              <span class="v4-sm v4-muted">A coleta fica a {{ f.minutes }} min do destino da corrida que você está terminando.</span>
            </div>
          }

          <button
            type="button"
            class="v4-btn v4-btn--primary v4-btn--xxl v4-btn--block"
            [attr.aria-busy]="isProcessing()"
            [disabled]="isProcessing()"
            (click)="onAccept()"
          >
            {{ isProcessing() ? 'Aceitando…' : 'Aceitar corrida' }}
          </button>
          <button
            type="button"
            class="v4-btn v4-btn--ghost v4-btn--block"
            [disabled]="isProcessing()"
            (click)="onDecline()"
          >
            Recusar
          </button>
          <span class="v4-sm v4-muted jx-offer-v4__hint">Recusar não baixa seu score. Deixar o tempo acabar, sim.</span>
        } @else if (resultState() === 'won') {
          <div class="jx-offer-sheet__terminal" role="status">
            <p class="jx-offer-sheet__won">Corrida aceita. Vá até a coleta.</p>
          </div>
        } @else if (resultState() === 'lost') {
          <jx-warn-banner
            message="Essa corrida acabou de ser aceita por outro entregador. Sem problema, a próxima é sua."
          />
        } @else if (resultState() === 'expired') {
          <jx-warn-banner message="Essa oferta expirou. Já estamos buscando a próxima para você." />
        } @else if (resultState() === 'error') {
          <jx-error-state message="Não deu para confirmar agora." retryLabel="Tentar de novo" (retry)="onAccept()" />
        } @else if (resultState() === 'gps_missing') {
          <jx-error-state
            message="Precisamos da sua localização para aceitar a corrida. Ative o GPS e tente de novo."
            retryLabel="Tentar de novo"
            (retry)="onAccept()"
          />
        }
      </div>
    </div>
    </div>
    }
  `,
  styles: [
    `
      .jx-offer-v4 { align-items: stretch !important; }
      .jx-offer-v4__dialog {
        display: flex; flex-direction: column; width: 100%; max-width: 480px; margin: 0 auto;
        height: 100%; max-height: 100dvh; overflow-y: auto; background: var(--surface-elevated);
      }
      .jx-offer-v4__top { flex: 1; min-height: 160px; justify-content: flex-start; }
      .jx-offer-v4__sheet { padding-bottom: calc(var(--jx-space-4) + env(safe-area-inset-bottom, 0px)); }
      .jx-offer-v4__hint { text-align: center; }
    `,
  ],
  styleUrl: './offer-sheet.component.scss',
})
export class OfferSheetComponent {
  private readonly _offer = signal<OfferOut | null>(null);
  private readonly _result = signal<OfferResult | null>(null);
  private readonly _processing = signal(false);

  /** The active offer (RN-013 — no full destination address). */
  @Input() set offer(value: OfferOut | null) {
    this._offer.set(value);
  }

  /** The terminal result (won/lost/expired/error) — null while deciding. */
  @Input() set result(value: OfferResult | null) {
    this._result.set(value);
  }

  /** True while the accept is in flight (the lock decides on the server). */
  @Input() set processing(value: boolean) {
    this._processing.set(value);
  }

  @Output() accept = new EventEmitter<number>();
  @Output() decline = new EventEmitter<number>();

  private readonly _ctx = signal<OfferContext | null>(null);

  /** v4: distância até a coleta, valor por km, encaixe na rota (pode não vir). */
  @Input() set context(value: OfferContext | null) {
    this._ctx.set(value);
  }

  protected readonly ctx = computed(() => {
    const c = this._ctx();
    return c && c.delivery_id === this._offer()?.delivery_id ? c : null;
  });
  protected readonly dropoffLine = computed(() => {
    const o = this._offer();
    if (!o) return '';
    if (!o.dropoff_address) return o.dropoff_neighborhood;
    return o.dropoff_number ? `${o.dropoff_address}, ${o.dropoff_number}` : o.dropoff_address;
  });
  protected readonly brl = brl;
  protected readonly km = km;
  protected readonly etaMin = computed(() => Math.max(1, Math.round((this._offer()?.eta_s ?? 0) / 60)));

  protected readonly offerData = computed(() => this._offer());
  protected readonly resultState = computed(() => this._result());
  protected readonly isProcessing = computed(() => this._processing());

  protected readonly value = computed(() => {
    const cents = this._offer()?.value_cents ?? null;
    return cents === null ? '—' : `+${formatBrl(cents / 100)}`;
  });

  protected readonly receiptText = computed(() => {
    const map: Record<string, string> = {
      dinheiro: 'Cliente paga em dinheiro',
      maquina_loja: 'Cliente paga na máquina da loja',
      aplicativo: 'Pago pelo aplicativo',
      ja_pago: 'Pedido já pago',
    };
    const method = this._offer()?.receipt_method;
    if (method) return map[method] ?? 'Pagamento direto';
    return this._offer()?.payment_method === 'direct' ? 'Pagamento direto' : 'Pago pelo Jaxegô';
  });

  protected readonly distanceKm = computed(() => {
    const m = this._offer()?.distance_m ?? null;
    if (m === null) return '~';
    const km = (m / 1000).toLocaleString('pt-BR', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
    return `~${km} km`;
  });

  protected onAccept(): void {
    const id = this._offer()?.delivery_id;
    if (id != null) this.accept.emit(id);
  }

  protected onDecline(): void {
    const id = this._offer()?.delivery_id;
    if (id != null) this.decline.emit(id);
  }
}
