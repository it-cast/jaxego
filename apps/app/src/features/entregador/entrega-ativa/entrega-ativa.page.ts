import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { ConfirmDialogComponent, type PaymentMethod } from '@jaxego/shared/components';
import {
  deliveryStateLabel,
  packageLabel as fmtPackage,
  paymentMethodOf,
} from '@jaxego/shared/util/delivery-format';
import {
  EmptyStateComponent,
  ErrorStateComponent,
  LoadingSkeletonComponent,
} from '@jaxego/shared/state';
import type { LatLng } from '@jaxego/shared/components/route-map/route-map.component';
import { CourierDelivery, EntregadorService } from '../entregador.service';
import { currentPosition } from '../geolocation.util';
import { RuaMapComponent, type RouteStop } from '../v4/rua-map.component';
import { SlideConfirmComponent } from '../v4/slide-confirm.component';
import { brl, haversineM, EntregadorV4Service, type HelpResult } from '../v4/v4.service';

/**
 * Entrega ativa (tela 05/tpl-c-active, F-06). The in-progress delivery the
 * courier is executing. States advance via PROOFS (RN-005), so the primary CTA
 * routes to the proof capture page:
 *   ACEITA   → "Coletei" → comprovar/pickup
 *   COLETADA → "Cheguei no destino" → comprovar/delivery (recusa → /refusal)
 * Destination address/recipient appear only AFTER pickup (RN-013) — the backend
 * already omits them pre-COLETADA, so we render what we get.
 */
/** Estados em que o destino exato pode aparecer para o entregador (RN-013). */
const DROPOFF_REVEALED = new Set(['COLETADA', 'ENTREGUE', 'RECUSADA_NO_DESTINO', 'FINALIZADA']);

function sameLatLng(a: LatLng | null, b: LatLng | null): boolean {
  return a === b || (!!a && !!b && a.lat === b.lat && a.lng === b.lng);
}

@Component({
  selector: 'jx-entregador-entrega-ativa',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    IonContent,
    RouterLink,
    EmptyStateComponent,
    ErrorStateComponent,
    LoadingSkeletonComponent,
    ConfirmDialogComponent,
    RuaMapComponent,
    SlideConfirmComponent,
  ],
  template: `
    <ion-content>
      @if (loading()) {
        <div class="v4-screen" aria-busy="true"><jx-loading-skeleton /></div>
      } @else if (error()) {
        <jx-error-state message="Não foi possível carregar sua corrida agora." (retry)="reload()" />
      } @else if (!delivery()) {
        <jx-empty-state
          icon="🛵"
          title="Nenhuma corrida em andamento"
          message="Quando você aceitar uma oferta, ela aparece aqui."
        />
      } @else {
        @let d = delivery()!;
        <div class="v4-stage">
          <div class="v4-stage__map jx-ativa__map">
            <jx-rua-map [stops]="stops()" ariaLabel="Mapa da corrida: você, a coleta e o destino" />
            <div class="v4-card v4-stage__float jx-ativa__top">
              <div class="v4-row">
                <a class="v4-btn v4-btn--ghost v4-btn--square" routerLink="/entregador/inicio" aria-label="Voltar para a Rua">‹</a>
                <span class="v4-col v4-col--tight v4-grow">
                  <span class="v4-sm v4-muted">Corrida <span class="v4-mono">#{{ d.id }}</span></span>
                  <span class="v4-title jx-ativa__headline">{{ headline() }}</span>
                </span>
                @if (etaMin() !== null) {
                  <span class="v4-mono v4-title jx-ativa__eta">{{ etaMin() }} min</span>
                }
              </div>
            </div>
            <button type="button" class="v4-btn v4-btn--danger v4-stage__float jx-ativa__help" aria-label="Pedir ajuda" (click)="openHelp()">
              Ajuda
            </button>
          </div>

          <div class="v4-sheet">
            <ol class="v4-line" aria-label="Etapas da corrida">
              <li class="is-done">Aceita</li>
              <li [class.is-now]="d.state === 'ACEITA'" [class.is-done]="d.state !== 'ACEITA'">Coleta</li>
              <li [class.is-now]="d.state === 'COLETADA'">A caminho</li>
              <li>Entrega</li>
            </ol>

            <div class="v4-col v4-col--tight">
              @if (d.state === 'ACEITA') {
                <span class="v4-title">A&nbsp; {{ d.merchant_trade_name ?? 'Coleta' }}</span>
                <span class="v4-sm v4-muted">{{ d.pickup_address }}@if (d.pickup_neighborhood) {, {{ d.pickup_neighborhood }}}</span>
                <span class="v4-sm v4-muted">Destino: {{ d.dropoff_neighborhood_name ?? 'bairro do cliente' }}. O endereço completo aparece depois da coleta.</span>
              } @else {
                <span class="v4-title">B&nbsp; {{ d.recipient_name ?? 'Cliente' }}</span>
                <span class="v4-sm">
                  {{ d.dropoff_address }}@if (d.dropoff_number) {, {{ d.dropoff_number }}}@if (d.dropoff_neighborhood_name) {, {{ d.dropoff_neighborhood_name }}}
                </span>
                @if (d.dropoff_complement) {<span class="v4-sm v4-muted">{{ d.dropoff_complement }}</span>}
                @if (d.dropoff_reference) {<span class="v4-sm v4-muted">Referência: {{ d.dropoff_reference }}</span>}
              }
            </div>

            <div class="v4-row">
              <a class="v4-btn jx-ativa__nav" [href]="wazeUrl()" target="_blank" rel="noopener">Navegar no Waze</a>
              @if (d.recipient_phone) {
                <button type="button" class="v4-btn v4-btn--flex" (click)="callPhone()">Ligar</button>
                <button type="button" class="v4-btn v4-btn--flex" (click)="openWhatsApp()">Mensagem</button>
              } @else {
                <a class="v4-btn v4-btn--flex" [href]="mapsUrl()" target="_blank" rel="noopener">Google Maps</a>
              }
            </div>

            <div class="v4-row v4-row--wrap v4-sm">
              @if (packageLabel()) {<span class="v4-chip">{{ packageLabel() }}</span>}
              @if (d.items_description) {<span class="v4-chip">{{ d.items_description }} (x{{ d.items_quantity }})</span>}
              @if (receiptLabel()) {<span class="v4-chip" [class.v4-chip--warn]="d.receipt_method === 'dinheiro'">{{ receiptLabel() }}</span>}
              @if (d.price_cents) {<span class="v4-chip">Seu frete {{ brl(d.price_cents) }}</span>}
              @if (d.notes) {<span class="v4-muted">Recado: {{ d.notes }}</span>}
            </div>

            @if (recipientNoteLabel(); as aviso) {
              <p class="v4-chip v4-chip--warn" role="status">Cliente avisou: {{ aviso }}</p>
            }

            @if (productImageUrl()) {
              <button type="button" class="jx-ativa__thumb" (click)="showLightbox.set(true)" aria-label="Ver foto do produto">
                <img [src]="productImageUrl()" alt="Foto do produto" />
              </button>
            }

            @if (d.state === 'ACEITA') {
              <jx-slide-confirm label="Deslize para confirmar a coleta" [busy]="acting()" (confirmed)="collect()" />
              <button type="button" class="v4-btn v4-btn--ghost" (click)="askCancelAcceptance()">Desistir da corrida</button>
            } @else if (d.state === 'COLETADA') {
              <jx-slide-confirm label="Deslize ao chegar no destino" [busy]="acting()" (confirmed)="advance()" />
              <button type="button" class="v4-btn v4-btn--ghost" (click)="askRefusal()">Cliente ausente ou recusou</button>
            }

            @if (actionError(); as err) {
              <p class="v4-err" role="alert">{{ err }}</p>
            }

            @if (next(); as n) {
              <button type="button" class="v4-row v4-sm v4-muted jx-ativa__next" (click)="goTo(n.id)">
                <span>Depois desta: <span class="v4-mono">#{{ n.id }}</span>, {{ n.merchant_trade_name ?? 'coleta' }}@if (n.dropoff_neighborhood_name) { para {{ n.dropoff_neighborhood_name }}}.</span>
              </button>
            }
          </div>
        </div>

        @if (showLightbox() && productImageUrl()) {
          <div class="jx-ativa__lightbox" role="presentation" (click)="$event.target === $event.currentTarget && showLightbox.set(false)" (keyup.escape)="showLightbox.set(false)">
            <button type="button" class="jx-ativa__lightbox-close" aria-label="Fechar foto">✕</button>
            <img [src]="productImageUrl()" alt="Foto do produto" />
          </div>
        }

        @if (helpOpen()) {
          <div class="jx-ativa__overlay" role="presentation" (click)="$event.target === $event.currentTarget && helpOpen.set(false)" (keyup.escape)="helpOpen.set(false)">
            <div class="v4-sheet jx-ativa__modal" role="dialog" aria-modal="true" aria-labelledby="jx-help-title">
              <h2 class="v4-h1" id="jx-help-title">Precisa de ajuda?</h2>
              @if (helpSent()) {
                <span class="v4-sm v4-muted" role="status">Registramos o pedido de ajuda com sua localização. A equipe da cidade vê no painel.</span>
              }
              <a class="v4-btn v4-btn--danger v4-btn--xl" href="tel:190">Ligar 190 (Polícia)</a>
              <a class="v4-btn v4-btn--xl" href="tel:192">Ligar 192 (SAMU)</a>
              @if (help()?.contact_phone_e164; as phone) {
                <a class="v4-btn v4-btn--xl" [href]="'tel:' + phone">Ligar para {{ help()?.contact_name ?? 'contato de emergência' }}</a>
                <a class="v4-btn v4-btn--xl" [href]="helpWhatsApp(phone)" target="_blank" rel="noopener">
                  Mandar minha localização para {{ help()?.contact_name ?? 'o contato' }}
                </a>
              } @else if (helpSent()) {
                <span class="v4-sm v4-muted">Você não tem contato de emergência. Cadastre em Perfil, Documentos e conta.</span>
              }
              <button type="button" class="v4-btn v4-btn--ghost" (click)="helpOpen.set(false)">Fechar</button>
            </div>
          </div>
        }

        @if (confirmDialog(); as cd) {
          <jx-confirm-dialog
            [title]="cd.title"
            [message]="cd.message"
            [confirmLabel]="cd.confirmLabel"
            (confirm)="confirmPending()"
            (cancel)="confirmDialog.set(null)"
          />
        }
      }
    </ion-content>
  `,
  styles: [
    `
      .jx-ativa__map { min-height: 40vh; }
      .jx-ativa__top { top: var(--jx-space-3); left: var(--jx-space-3); right: var(--jx-space-3); padding: var(--jx-space-3); }
      .jx-ativa__headline { font-size: var(--jx-text-md); }
      .jx-ativa__eta { font-size: var(--jx-text-xl); }
      .jx-ativa__help { right: var(--jx-space-3); bottom: 32px; background: var(--surface-elevated); }
      .jx-ativa__nav { flex: 1.4; }
      .jx-ativa__thumb { border: 0; background: transparent; padding: 0; cursor: pointer; }
      .jx-ativa__thumb img { width: 100%; max-height: 160px; object-fit: cover; border-radius: var(--jx-radius-md); }
      .jx-ativa__next { background: transparent; border: 0; padding: 0; font: inherit; text-align: left; cursor: pointer; }
      .jx-ativa__lightbox {
        position: fixed; inset: 0; z-index: 3000; background: var(--surface-overlay);
        display: flex; align-items: center; justify-content: center;
      }
      .jx-ativa__lightbox img { max-width: 95vw; max-height: 90vh; object-fit: contain; }
      .jx-ativa__lightbox-close {
        position: absolute; top: 16px; right: 16px; width: 44px; height: 44px; border: 0; border-radius: 50%;
        background: var(--surface-elevated); color: var(--text); font-size: 20px; cursor: pointer;
      }
      .jx-ativa__overlay {
        position: fixed; inset: 0; z-index: 2500; background: var(--surface-overlay);
        display: flex; align-items: flex-end; justify-content: center;
      }
      .jx-ativa__modal { width: 100%; max-width: 480px; padding-bottom: calc(var(--jx-space-5) + env(safe-area-inset-bottom, 0px)); }
    `,
  ],
})
export class EntregadorEntregaAtivaPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly svc = inject(EntregadorService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  private readonly v4 = inject(EntregadorV4Service);
  protected readonly brl = brl;
  protected readonly me = signal<LatLng | null>(null, { equal: sameLatLng });
  protected readonly others = signal<CourierDelivery[]>([]);
  protected readonly acting = signal(false);
  protected readonly helpOpen = signal(false);
  protected readonly helpSent = signal(false);
  protected readonly help = signal<HelpResult | null>(null);

  /** Você → A (coleta) → B (destino, só depois da coleta — RN-013). */
  protected readonly stops = computed<RouteStop[]>(() => {
    const d = this.delivery();
    const out: RouteStop[] = [];
    const me = this.me();
    const a = this.pickupPoint();
    const b = this.dropoffPoint();
    if (me) out.push({ ...me, label: 'você', kind: 'courier' });
    if (a && d?.state === 'ACEITA') out.push({ ...a, label: 'A', kind: 'store' });
    if (b) out.push({ ...b, label: 'B', kind: 'destination' });
    return out;
  });

  /** Minutos até o próximo ponto, a ~15 km/h (estimativa simples, sem trânsito). */
  protected readonly etaMin = computed<number | null>(() => {
    const me = this.me();
    const target = this.delivery()?.state === 'ACEITA' ? this.pickupPoint() : this.dropoffPoint();
    if (!me || !target) return null;
    return Math.max(1, Math.round(haversineM(me, target) / 250));
  });

  protected readonly headline = computed(() => {
    const d = this.delivery();
    if (!d) return '';
    if (d.state === 'ACEITA') return `Coletar na ${d.merchant_trade_name ?? 'loja'}`;
    return `Entregar ${d.dropoff_neighborhood_name ? 'na ' + d.dropoff_neighborhood_name : 'ao cliente'}`;
  });

  /** A próxima corrida aceita (quando tem mais de uma ao mesmo tempo). */
  protected readonly next = computed(() => this.others().find((o) => o.id !== this.delivery()?.id) ?? null);

  protected readonly delivery = signal<CourierDelivery | null>(null);

  /** Pontos do mapa da rota (redesign v3 §7). Igualdade por coordenada: um
   * reload com os mesmos pontos não redesenha/reenquadra o mapa. */
  protected readonly pickupPoint = computed<LatLng | null>(
    () => {
      const d = this.delivery();
      return d?.pickup_lat != null && d.pickup_lng != null ? { lat: d.pickup_lat, lng: d.pickup_lng } : null;
    },
    { equal: sameLatLng }
  );
  /** Destino só depois da coleta (RN-013). Gate pelo ESTADO, não pela presença
   * dos campos: hoje a API do entregador devolve as coordenadas também antes da
   * coleta (TD-V3-05), então o mapa não pode confiar nela. */
  protected readonly dropoffPoint = computed<LatLng | null>(
    () => {
      const d = this.delivery();
      return d && DROPOFF_REVEALED.has(d.state) && d.dropoff_lat != null && d.dropoff_lng != null
        ? { lat: d.dropoff_lat, lng: d.dropoff_lng }
        : null;
    },
    { equal: sameLatLng }
  );
  protected readonly loading = signal(true);
  protected readonly error = signal(false);
  protected readonly productImageUrl = signal<string | null>(null);
  protected readonly showLightbox = signal(false);
  protected readonly actionError = signal<string | null>(null);

  protected readonly confirmDialog = signal<{
    title: string;
    message: string;
    confirmLabel: string;
    action: () => void | Promise<void>;
  } | null>(null);

  protected fmtPhone(e164: string | null): string {
    if (!e164) return '';
    const digits = e164.replace(/^\+55/, '');
    if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
    if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
    return e164;
  }

  protected packageLabel(): string {
    return fmtPackage(this.delivery() ?? {});
  }

  protected payMethod(): PaymentMethod {
    return paymentMethodOf(this.delivery()?.payment_method);
  }

  async ngOnInit(): Promise<void> {
    await this.reload();
  }

  protected async reload(): Promise<void> {
    const courierId = this.auth.me()?.courier_id;
    if (!courierId) {
      this.loading.set(false);
      this.delivery.set(null);
      return;
    }
    this.loading.set(true);
    this.error.set(false);
    try {
      const deliveryIdParam = this.route.snapshot.queryParamMap.get('deliveryId');
      const deliveryId = deliveryIdParam ? parseInt(deliveryIdParam, 10) : null;
      const d = deliveryId
        ? await this.svc.getDelivery(courierId, deliveryId)
        : await this.svc.activeDelivery(courierId);
      this.delivery.set(d);
      void this.svc.activeDeliveries(courierId).then((l) => this.others.set(l), () => this.others.set([]));
      void currentPosition().then((p) => p && this.me.set(p));
      if (d?.has_image) {
        const url = await this.svc.deliveryImageUrl(courierId, d.id);
        this.productImageUrl.set(url);
      } else {
        this.productImageUrl.set(null);
      }
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected stateLabel(): string {
    return deliveryStateLabel(this.delivery()?.state);
  }

  protected stepLabel(): string {
    return this.delivery()?.state === 'COLETADA'
      ? 'A caminho do destino'
      : 'Indo coletar';
  }

  protected primaryLabel(): string {
    return this.delivery()?.state === 'COLETADA'
      ? 'Cheguei no destino'
      : 'Coletei';
  }

  protected steps(): { key: string; label: string; done: boolean; current: boolean }[] {
    const state = this.delivery()?.state;
    const collected = state === 'COLETADA';
    const steps = [
      { key: 'aceita', label: 'Aceita', done: true, current: false },
      { key: 'coleta', label: 'Coletar', done: collected, current: !collected },
      { key: 'entrega', label: 'Entregar no destino', done: false, current: collected },
    ];
    // Sem comprovação a entrega finaliza direto ao chegar (advance → finalizeNoProof): não há etapa de comprovar
    if (this.delivery()?.proof_method !== 'none') {
      steps.push({ key: 'comprovar', label: 'Comprovar entrega', done: false, current: false });
    }
    return steps;
  }

  protected receiptLabel(): string {
    const map: Record<string, string> = {
      dinheiro: 'Dinheiro',
      maquina_loja: 'Máquina da loja',
      aplicativo: 'Aplicativo',
      ja_pago: 'Já pago',
    };
    return map[this.delivery()?.receipt_method ?? ''] ?? '';
  }

  /** Recado do cliente pelo rastreio (frente D): "vou descer" ou "deixar na portaria". */
  protected recipientNoteLabel(): string {
    const map: Record<string, string> = {
      vou_descer: 'vai descer para receber',
      deixar_portaria: 'pode deixar na portaria',
    };
    return map[this.delivery()?.recipient_note ?? ''] ?? '';
  }

  protected pickupMapsUrl(): string {
    const d = this.delivery();
    if (!d) return '';
    return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(d.pickup_address)}&travelmode=driving`;
  }

  protected dropoffMapsUrl(): string {
    const d = this.delivery();
    if (!d?.dropoff_address) return '';
    const addr = d.dropoff_number ? `${d.dropoff_address}, ${d.dropoff_number}` : d.dropoff_address;
    return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addr)}&travelmode=driving`;
  }

  protected routeMapsUrl(): string {
    const d = this.delivery();
    if (!d?.dropoff_address) return '';
    const origin = encodeURIComponent(d.pickup_address);
    const dest = encodeURIComponent(d.dropoff_number ? `${d.dropoff_address}, ${d.dropoff_number}` : d.dropoff_address);
    return `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}&travelmode=driving`;
  }

  protected callPhone(): void {
    const phone = this.delivery()?.recipient_phone;
    if (!phone) return;
    window.location.href = `tel:${phone}`;
  }

  protected openWhatsApp(): void {
    const phone = this.delivery()?.recipient_phone;
    if (!phone) return;
    const number = phone.replace(/^\+/, '');
    window.open(`https://wa.me/${number}`, '_blank');
  }

  protected askRefusal(): void {
    this.confirmDialog.set({
      title: 'Deseja realmente reportar ausência/recusa?',
      message: 'Isso registra que não foi possível concluir a entrega no destino.',
      confirmLabel: 'Confirmar',
      action: () => this.refusal(),
    });
  }

  protected askCancelAcceptance(): void {
    this.confirmDialog.set({
      title: 'Deseja realmente cancelar esta entrega?',
      message: 'Ela volta pra fila e outro entregador poderá aceitá-la. Só dá pra fazer isso antes de coletar o pedido.',
      confirmLabel: 'Cancelar entrega',
      action: () => this.cancelAcceptance(),
    });
  }

  protected async confirmPending(): Promise<void> {
    const pending = this.confirmDialog();
    this.confirmDialog.set(null);
    if (pending) await pending.action();
  }

  protected async collect(): Promise<void> {
    const d = this.delivery();
    const courierId = this.auth.me()?.courier_id;
    if (!d || !courierId) return;
    const pos = await currentPosition();
    if (pos === null) {
      this.actionError.set('Precisamos da sua localização para confirmar a coleta. Ative o GPS e tente de novo.');
      return;
    }
    this.actionError.set(null);
    this.acting.set(true);
    try {
      await this.svc.markCollected(courierId, d.id, pos.lat, pos.lng);
      await this.reload();
    } catch {
      this.actionError.set('Não deu para confirmar a coleta agora. Tente de novo.');
    } finally {
      this.acting.set(false);
    }
  }

  protected async advance(): Promise<void> {
    const d = this.delivery();
    const courierId = this.auth.me()?.courier_id;
    if (!d || !courierId) return;
    const pos = await currentPosition();
    if (pos === null) {
      this.actionError.set('Precisamos da sua localização para confirmar a chegada. Ative o GPS e tente de novo.');
      return;
    }
    this.actionError.set(null);
    this.acting.set(true);
    try {
      await this.svc.markArrived(courierId, d.id, pos.lat, pos.lng);
      if (d.proof_method === 'none') {
        await this.svc.finalizeNoProof(courierId, d.id, pos.lat, pos.lng);
        void this.router.navigate(['/entregador/entrega', d.id, 'concluida']);
      } else {
        void this.router.navigate(['/entregador/entrega', d.id, 'comprovar', 'delivery']);
      }
    } catch {
      this.actionError.set('Não deu para confirmar a chegada agora. Tente de novo.');
    } finally {
      this.acting.set(false);
    }
  }

  protected wazeUrl(): string {
    const d = this.delivery();
    if (!d) return '';
    const p = d.state === 'ACEITA' ? this.pickupPoint() : this.dropoffPoint();
    if (p) return `https://waze.com/ul?ll=${p.lat},${p.lng}&navigate=yes`;
    const addr = d.state === 'ACEITA' ? d.pickup_address : `${d.dropoff_address ?? ''} ${d.dropoff_number ?? ''}`;
    return `https://waze.com/ul?q=${encodeURIComponent(addr.trim())}&navigate=yes`;
  }

  protected mapsUrl(): string {
    return this.delivery()?.state === 'ACEITA' ? this.pickupMapsUrl() : this.routeMapsUrl();
  }

  protected goTo(id: number): void {
    void this.router.navigate(['/entregador/entrega-ativa'], { queryParams: { deliveryId: id } }).then(() => this.reload());
  }

  /** Ajuda: registra no servidor (com a posição) e mostra quem chamar. */
  protected async openHelp(): Promise<void> {
    this.helpOpen.set(true);
    const courierId = this.auth.me()?.courier_id;
    if (!courierId || this.helpSent()) return;
    const pos = this.me() ?? (await currentPosition());
    try {
      this.help.set(
        await this.v4.help(courierId, { delivery_id: this.delivery()?.id ?? null, lat: pos?.lat ?? null, lng: pos?.lng ?? null }),
      );
      this.helpSent.set(true);
    } catch {
      /* sem rede: os botões de 190/192 continuam funcionando */
    }
  }

  protected helpWhatsApp(phone: string): string {
    const p = this.me();
    const where = p ? ` Estou aqui: https://maps.google.com/?q=${p.lat},${p.lng}` : '';
    const text = `Preciso de ajuda durante uma entrega do Jaxegô.${where}`;
    return `https://wa.me/${phone.replace(/^\+/, '')}?text=${encodeURIComponent(text)}`;
  }

  private refusal(): void {
    const d = this.delivery();
    if (!d) return;
    void this.router.navigate(['/entregador/entrega', d.id, 'comprovar', 'refusal']);
  }

  /** Desiste depois de aceitar, antes de coletar (CORRECAO-262) — a entrega volta
   * pra fila pra outro entregador aceitar; deixa de ser "minha", então sai da tela. */
  private async cancelAcceptance(): Promise<void> {
    const d = this.delivery();
    const courierId = this.auth.me()?.courier_id;
    if (!d || !courierId) return;
    const pos = await currentPosition();
    if (pos === null) {
      this.actionError.set('Precisamos da sua localização pra cancelar. Ative o GPS e tente de novo.');
      return;
    }
    this.actionError.set(null);
    try {
      await this.svc.cancelAcceptance(courierId, d.id, pos.lat, pos.lng);
      void this.router.navigate(['/entregador/inicio']);
    } catch {
      this.actionError.set('Não foi possível cancelar agora. Tente de novo.');
    }
  }
}
