import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { CourierDelivery, EntregadorService } from '../entregador.service';
import { EntregadorV4Service, brl, hhmm, km, type PickupReason, type TodaySummary } from '../v4/v4.service';

/**
 * Corrida concluída (wireframe v4 E-Concluida): ganho em destaque, dinheiro que ficou com
 * você, meta do dia, avaliação da coleta (1 a 5 e motivos) e a próxima corrida.
 */
const REASONS: { id: PickupReason; label: string }[] = [
  { id: 'pronto_na_hora', label: 'Pedido pronto na hora' },
  { id: 'esperei_demais', label: 'Esperei demais' },
  { id: 'endereco_errado', label: 'Endereço errado' },
  { id: 'atendimento_bom', label: 'Atendimento bom' },
  { id: 'pacote_mal_embalado', label: 'Pacote mal embalado' },
];

@Component({
  selector: 'jx-entregador-concluida',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonContent, RouterLink],
  template: `
    <ion-content>
      <div class="v4-screen jx-done">
        @if (delivery(); as d) {
          <span class="v4-sm v4-muted">
            Corrida <span class="v4-mono">#{{ d.id }}</span> {{ finishedLabel() }}
          </span>
          @if (refused()) {
            <span class="v4-title jx-done__title">Entrega não concluída</span>
            <p class="v4-sm v4-muted">Registramos que não foi possível entregar no destino. A equipe revisa e você é avisado.</p>
          } @else {
            <span class="v4-huge v4-gain" [attr.aria-label]="'Você ganhou ' + brl(earned())">{{ brl(earned(), { sign: true }) }}</span>
          }
          <div class="v4-row v4-row--wrap v4-sm">
            @if (d.distance_m) {<span class="v4-chip">{{ km(d.distance_m) }}</span>}
            @if (!refused()) {<span class="v4-chip">foto e GPS ok</span>}
          </div>

          @if (cashHeld(); as cash) {
            <div class="v4-card v4-card--strong">
              <span class="v4-title">Você está com {{ brl(cash) }} da {{ d.merchant_trade_name ?? 'loja' }}</span>
              <span class="v4-sm v4-muted">Foi o que o cliente pagou em dinheiro. Entregue à loja na próxima coleta.</span>
              <button type="button" class="v4-btn" [disabled]="cashHandedOver()" (click)="cashHandedOver.set(true)">
                {{ cashHandedOver() ? 'Anotado, obrigado' : 'Já entreguei à loja' }}
              </button>
            </div>
          }

          @if (goal(); as g) {
            <div class="v4-col v4-col--tight">
              <div class="v4-row v4-sm">
                <span>Meta do dia</span>
                <span class="v4-spacer"></span>
                <span class="v4-mono">{{ brl(todayCents(), { noCents: true }) }} de {{ brl(g, { noCents: true }) }}</span>
              </div>
              <div class="v4-bar v4-bar--money" role="progressbar" [attr.aria-valuenow]="goalPct()" aria-valuemin="0" aria-valuemax="100" aria-label="Meta do dia">
                <span [style.width.%]="goalPct()"></span>
              </div>
            </div>
          }

          @if (d.state !== 'RECUSADA_NO_DESTINO') {
            <div class="v4-col">
              <span class="v4-label">Como foi a coleta na loja?</span>
              @if (rated()) {
                <span class="v4-sm v4-muted" role="status">Obrigado! Sua nota ajuda outros entregadores.</span>
              } @else {
                <div class="v4-row" role="group" aria-label="Nota para a loja">
                  @for (n of [1, 2, 3, 4, 5]; track n) {
                    <button type="button" class="v4-btn v4-btn--flex" [class.v4-btn--primary]="stars() === n" [attr.aria-pressed]="stars() === n" (click)="pick(n)">{{ n }}</button>
                  }
                </div>
                @if (stars() > 0) {
                  <div class="v4-row v4-row--wrap" role="group" aria-label="Motivos">
                    @for (r of reasons; track r.id) {
                      <button type="button" class="v4-chip" [class.v4-chip--on]="chosen().includes(r.id)" [attr.aria-pressed]="chosen().includes(r.id)" (click)="toggle(r.id)">{{ r.label }}</button>
                    }
                  </div>
                  <button type="button" class="v4-btn" [disabled]="sending()" (click)="send()">{{ sending() ? 'Enviando…' : 'Enviar avaliação' }}</button>
                }
                @if (rateError()) {<p class="v4-err" role="alert">Não deu para enviar agora. Tente de novo.</p>}
              }
            </div>
          }

          <span class="v4-spacer"></span>
          @if (next(); as n) {
            <div class="v4-card">
              <span class="v4-title">Próxima: <span class="v4-mono">#{{ n.id }}</span></span>
              <span class="v4-sm v4-muted">{{ n.merchant_trade_name ?? 'Coleta' }}@if (n.price_cents) {, <span class="v4-mono">{{ brl(n.price_cents, { sign: true }) }}</span>}</span>
            </div>
            <a class="v4-btn v4-btn--primary v4-btn--xl" routerLink="/entregador/entrega-ativa" [queryParams]="{ deliveryId: n.id }">Ir para a próxima coleta</a>
            <a class="v4-btn v4-btn--ghost" routerLink="/entregador/inicio">Voltar para a rua</a>
          } @else {
            <a class="v4-btn v4-btn--primary v4-btn--xl" routerLink="/entregador/inicio">Voltar para a rua</a>
          }
        } @else {
          <span class="v4-muted" role="status">Carregando a corrida…</span>
          <a class="v4-btn v4-btn--primary v4-btn--xl" routerLink="/entregador/inicio">Voltar para a rua</a>
        }
      </div>
    </ion-content>
  `,
  styles: [`.jx-done__title { font-size: var(--jx-text-xl); }`],
})
export class EntregadorConcluidaPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly auth = inject(AuthService);
  private readonly svc = inject(EntregadorService);
  private readonly v4 = inject(EntregadorV4Service);

  protected readonly brl = brl;
  protected readonly km = km;
  protected readonly reasons = REASONS;

  protected readonly delivery = signal<CourierDelivery | null>(null);
  protected readonly today = signal<TodaySummary | null>(null);
  protected readonly others = signal<CourierDelivery[]>([]);
  protected readonly stars = signal(0);
  protected readonly chosen = signal<PickupReason[]>([]);
  protected readonly rated = signal(false);
  protected readonly sending = signal(false);
  protected readonly rateError = signal(false);
  protected readonly cashHandedOver = signal(false);

  protected readonly refused = computed(() => this.delivery()?.state === 'RECUSADA_NO_DESTINO');
  protected readonly earned = computed(() => {
    const d = this.delivery();
    return d ? (d.price_cents ?? d.fee_cents) : 0;
  });
  /** Dinheiro que o cliente pagou em mãos e que o entregador deve repassar à loja. */
  protected readonly cashHeld = computed(() => {
    const d = this.delivery();
    return d && d.receipt_method === 'dinheiro' && d.state !== 'RECUSADA_NO_DESTINO' ? (d.price_cents ?? null) : null;
  });
  protected readonly goal = computed(() => this.today()?.daily_goal_cents ?? null);
  protected readonly todayCents = computed(() => this.today()?.earnings_cents ?? 0);
  protected readonly goalPct = computed(() => {
    const g = this.goal();
    return g ? Math.min(100, Math.round((this.todayCents() / g) * 100)) : 0;
  });
  protected readonly next = computed(() => this.others().find((o) => o.id !== this.delivery()?.id) ?? null);

  async ngOnInit(): Promise<void> {
    const id = Number(this.route.snapshot.paramMap.get('id') ?? 0);
    const courierId = this.auth.me()?.courier_id;
    if (!id || !courierId) return;
    try {
      this.delivery.set(await this.svc.getDelivery(courierId, id));
    } catch {
      this.delivery.set(null);
    }
    void this.v4.today(courierId).then((t) => this.today.set(t));
    void this.svc.activeDeliveries(courierId).then((l) => this.others.set(l), () => this.others.set([]));
    void this.v4.pickupRating(courierId, id).then((r) => {
      if (r) this.rated.set(true);
    });
  }

  protected finishedLabel(): string {
    return this.refused() ? 'encerrada' : `finalizada às ${hhmm(new Date().toISOString())}`;
  }

  protected pick(n: number): void {
    this.stars.set(n);
  }

  protected toggle(r: PickupReason): void {
    this.chosen.update((c) => (c.includes(r) ? c.filter((x) => x !== r) : [...c, r]));
  }

  protected async send(): Promise<void> {
    const courierId = this.auth.me()?.courier_id;
    const d = this.delivery();
    if (!courierId || !d || !this.stars()) return;
    this.sending.set(true);
    this.rateError.set(false);
    try {
      await this.v4.ratePickup(courierId, d.id, this.stars(), this.chosen());
      this.rated.set(true);
    } catch {
      this.rateError.set(true);
    } finally {
      this.sending.set(false);
    }
  }
}
