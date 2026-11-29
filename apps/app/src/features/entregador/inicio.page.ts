import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { DotsLoaderComponent } from '@jaxego/shared/components';
import { WarnBannerComponent } from '@jaxego/shared/state';
import { OfferMonitorService } from './oferta/offer-monitor.service';
import { CourierDelivery, EntregadorService } from './entregador.service';
import { CourierLocationService } from './courier-location.service';
import { currentPosition } from './geolocation.util';
import { RuaMapComponent, type MapPoint } from './v4/rua-map.component';
import { CourierPauseService } from './v4/pause.service';
import {
  brl,
  duration,
  hhmm,
  km,
  EntregadorV4Service,
  type DemandOut,
  type TodaySummary,
} from './v4/v4.service';

/**
 * Rua — início do entregador (wireframe v4 E-Rua.html). Mapa como chão, com "onde tem
 * pedido agora" (zonas com pedidos na última hora); folha embaixo com o dia (corridas,
 * ganho, por hora online), meta do dia, a sugestão de zona e as ações Meus preços e
 * Pausar 15 min. A oferta aparece por cima de qualquer tela (shell). Só tokens.
 */
@Component({
  selector: 'jx-entregador-inicio',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonContent, RouterLink, WarnBannerComponent, DotsLoaderComponent, RuaMapComponent],
  template: `
    <ion-content>
      @if (initialLoading()) {
        <jx-dots-loader />
      } @else {
        <div class="v4-stage">
          <div class="v4-stage__map jx-rua__map">
            <jx-rua-map [me]="me()" [zones]="demand()?.zones ?? []" ariaLabel="Mapa com sua posição e onde tem pedido agora" />

            <div class="v4-card v4-stage__float jx-rua__status">
              <div class="v4-row">
                <span class="v4-col v4-col--tight v4-grow">
                  @if (pausedUntil(); as p) {
                    <span class="v4-title jx-rua__status-title">Em pausa até {{ hhmm(p.toISOString()) }}</span>
                    <span class="v4-sm v4-muted">Sem ofertas até lá. Volta sozinho.</span>
                  } @else if (online()) {
                    <span class="v4-title jx-rua__status-title">Você está online</span>
                    <span class="v4-sm v4-muted">
                      @if (today()?.online_minutes) {há {{ duration(today()!.online_minutes) }}, }GPS {{ gpsOk() ? 'ok' : 'sem sinal' }}@if (onlineUntil()) {, até {{ fmtOnlineUntil() }}}
                    </span>
                  } @else {
                    <span class="v4-title jx-rua__status-title">Você está offline</span>
                    <span class="v4-sm v4-muted">Fique online para receber ofertas.</span>
                  }
                </span>
                <button
                  type="button"
                  class="v4-toggle"
                  role="switch"
                  [attr.aria-checked]="online()"
                  [attr.aria-label]="online() ? 'Ficar offline' : 'Ficar online'"
                  [disabled]="toggleDisabled() || busyToggle()"
                  (click)="setOnline(!online())"
                ></button>
              </div>
            </div>

            @if (online() && hasDemand()) {
              <div class="v4-card v4-stage__float jx-rua__legend v4-sm">Onde tem pedido agora</div>
            }
          </div>

          <div class="v4-sheet jx-rua__sheet">
            @if (kycPending()) {
              <div class="v4-note v4-note--warn">
                <span class="v4-title">Termine sua validação para ficar online</span>
                <span class="v4-sm v4-muted">Enquanto isso, já dá para escolher zonas e preços.</span>
                <div class="v4-row jx-rua__note-actions">
                  <button type="button" class="v4-btn" (click)="goDocumentacao()">Ver validação</button>
                  <a class="v4-btn v4-btn--ghost" routerLink="/entregador/cobertura">Zonas e preços</a>
                </div>
              </div>
            }
            @if (meiPending()) {
              <jx-warn-banner message="Você ainda não tem MEI ativo. Pode entregar recebendo direto da loja." />
            }

            @for (d of actives(); track d.id) {
              <button type="button" class="v4-card v4-card--strong jx-rua__active" (click)="goActive(d.id)">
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

            <div class="v4-row">
              <span class="v4-col v4-col--tight v4-grow">
                <span class="v4-sm v4-muted">Hoje, {{ today()?.deliveries ?? 0 }} corrida{{ (today()?.deliveries ?? 0) === 1 ? '' : 's' }}</span>
                <span class="v4-big v4-gain">{{ brl(today()?.earnings_cents ?? 0, { sign: true }) }}</span>
              </span>
              @if (today()?.per_hour_cents) {
                <span class="v4-col v4-col--tight v4-right">
                  <span class="v4-sm v4-muted">por hora online</span>
                  <span class="v4-mono v4-title">{{ brl(today()!.per_hour_cents) }}</span>
                </span>
              }
            </div>

            @if (goal(); as g) {
              <div class="v4-col v4-col--tight">
                <div class="v4-row v4-sm">
                  <span>Meta do dia</span>
                  <span class="v4-spacer"></span>
                  <span class="v4-mono">{{ brl(today()?.earnings_cents ?? 0, { noCents: true }) }} de {{ brl(g, { noCents: true }) }}</span>
                </div>
                <div
                  class="v4-bar v4-bar--money"
                  role="progressbar"
                  aria-label="Meta do dia"
                  [attr.aria-valuenow]="goalPct()"
                  aria-valuemin="0"
                  aria-valuemax="100"
                >
                  <span [style.width.%]="goalPct()"></span>
                </div>
              </div>
            } @else {
              <a class="v4-link v4-sm" routerLink="/entregador/perfil/documentacao">Definir uma meta do dia</a>
            }

            @if (suggestion(); as s) {
              <div class="v4-note">
                <span class="v4-title">{{ s.zona_nome }} está pedindo mais</span>
                <span class="v4-sm v4-muted">
                  {{ s.orders_last_hour }} pedido{{ s.orders_last_hour === 1 ? '' : 's' }} na última hora,
                  {{ s.couriers_online }} entregador{{ s.couriers_online === 1 ? '' : 'es' }} por lá.@if (s.distance_m !== null) { Você está a {{ km(s.distance_m) }}.}
                </span>
              </div>
            } @else if (online() && !actives().length) {
              <div class="v4-row v4-sm v4-muted jx-rua__waiting" role="status">
                <span class="jx-rua__pulse" aria-hidden="true"></span>
                Aguardando ofertas da sua área
              </div>
            }

            <div class="v4-row">
              <a class="v4-btn v4-btn--flex" routerLink="/entregador/cobertura">Meus preços</a>
              @if (pausedUntil()) {
                <button type="button" class="v4-btn v4-btn--flex" [disabled]="busyToggle()" (click)="endPause()">Voltar agora</button>
              } @else if (online()) {
                <button type="button" class="v4-btn v4-btn--flex" [disabled]="busyToggle()" (click)="pause15()">Pausar 15 min</button>
              } @else {
                <a class="v4-btn v4-btn--flex v4-btn--ghost" routerLink="/entregador/sem-resposta">Sem entregador</a>
              }
            </div>
            @if (online()) {
              <a class="v4-link v4-sm" routerLink="/entregador/sem-resposta">Ver corridas sem entregador</a>
            }
            @if (error()) {
              <p class="v4-err" role="alert">{{ error() }}</p>
            }
          </div>
        </div>

        @if (showOnlineModal()) {
          <div class="jx-home-overlay" role="presentation" (click)="$event.target === $event.currentTarget && cancelOnline()" (keyup.escape)="cancelOnline()">
            <div class="jx-home-modal" role="dialog" aria-modal="true" aria-labelledby="jx-online-title">
              <h2 class="jx-home-modal__title" id="jx-online-title">Até quando quer ficar online?</h2>
              <input
                type="time"
                class="jx-home-modal__time"
                aria-label="Horário para ficar offline"
                [value]="onlineUntilTime()"
                (change)="onlineUntilTime.set($any($event.target).value)"
              />
              <p class="jx-home-modal__privacy">
                Enquanto estiver online, sua localização é registrada (a cada 5 min, e a cada 1 min durante uma
                entrega) para distribuir as entregas e mostrar o trajeto à loja e ao admin. Os registros são apagados
                em 7 dias.
              </p>
              <button type="button" class="v4-btn v4-btn--primary v4-btn--xl v4-btn--block" (click)="confirmOnline()">Ficar online</button>
              <button type="button" class="v4-btn v4-btn--ghost v4-btn--block" (click)="cancelOnline()">Cancelar</button>
            </div>
          </div>
        }
      }
    </ion-content>
  `,
  styles: [
    `
      .jx-rua__map { min-height: 46vh; }
      .jx-rua__status { top: var(--jx-space-3); left: var(--jx-space-3); right: var(--jx-space-3); padding: var(--jx-space-3); }
      .jx-rua__status-title { font-size: var(--jx-text-md); }
      .jx-rua__legend { top: 84px; left: var(--jx-space-3); padding: 6px 10px; gap: 0; }
      .jx-rua__sheet { padding-bottom: var(--jx-space-5); }
      .jx-rua__active { text-align: left; font: inherit; color: var(--text); cursor: pointer; width: 100%; }
      .jx-rua__note-actions { margin-top: var(--jx-space-2); flex-wrap: wrap; }
      .jx-rua__waiting { justify-content: center; padding: var(--jx-space-2) 0; }
      .jx-rua__pulse {
        width: 10px; height: 10px; border-radius: 50%; background: var(--brand-vivid);
        animation: jx-rua-pulse 1.6s ease-in-out infinite;
      }
      @keyframes jx-rua-pulse { 50% { opacity: 0.3; } }
      @media (prefers-reduced-motion: reduce) { .jx-rua__pulse { animation: none; } }

      .jx-home-overlay {
        position: fixed; inset: 0; z-index: 2000; background: var(--surface-overlay);
        display: flex; align-items: flex-end; justify-content: center;
      }
      .jx-home-modal {
        width: 100%; max-width: 420px; background: var(--surface-elevated);
        border-radius: 20px 20px 0 0; padding: var(--jx-space-5);
        display: flex; flex-direction: column; gap: var(--jx-space-3);
        animation: jx-home-slide 0.3s cubic-bezier(0.22, 1, 0.36, 1) forwards;
      }
      @keyframes jx-home-slide { from { transform: translateY(100%); } to { transform: translateY(0); } }
      @media (prefers-reduced-motion: reduce) { .jx-home-modal { animation: none; } }
      .jx-home-modal__privacy { margin: 0; font-size: var(--jx-text-xs); line-height: 1.45; text-align: center; color: var(--text-muted); }
      .jx-home-modal__title { margin: 0; font-size: var(--jx-text-lg); font-weight: 700; text-align: center; }
      .jx-home-modal__time {
        width: 100%; min-height: 56px; border: 2px solid var(--text); border-radius: var(--jx-radius-lg);
        padding: 0 var(--jx-space-3); font: 700 var(--jx-text-2xl) var(--jx-font-mono); color: var(--text);
        text-align: center; background: transparent; box-sizing: border-box;
      }
    `,
  ],
})
export class EntregadorInicioPage implements OnInit, OnDestroy {
  private readonly auth = inject(AuthService);
  private readonly svc = inject(EntregadorService);
  private readonly v4 = inject(EntregadorV4Service);
  private readonly monitor = inject(OfferMonitorService);
  private readonly router = inject(Router);
  private readonly locationSvc = inject(CourierLocationService);
  private readonly pauseSvc = inject(CourierPauseService);

  protected readonly initialLoading = signal(true);
  protected readonly online = signal(false);
  protected readonly onlineUntil = signal<Date | null>(null);
  protected readonly showOnlineModal = signal(false);
  // 23:59 = até o fim do dia (o entregador pode mudar no campo)
  protected readonly onlineUntilTime = signal('23:59');
  private onlineTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  protected readonly actives = signal<CourierDelivery[]>([]);
  protected readonly today = signal<TodaySummary | null>(null);
  protected readonly demand = signal<DemandOut | null>(null);
  protected readonly me = signal<MapPoint | null>(null);
  protected readonly gpsOk = signal(false);
  protected readonly busyToggle = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly pausedUntil = this.pauseSvc.pausedUntil;

  protected readonly brl = brl;
  protected readonly km = km;
  protected readonly hhmm = hhmm;
  protected readonly duration = duration;

  protected readonly kycPending = computed(() => {
    const s = this.auth.me()?.status ?? 'active';
    return s !== 'active' && s !== 'mei_pending';
  });
  protected readonly meiPending = computed(() => this.auth.me()?.status === 'mei_pending');
  protected readonly toggleDisabled = computed(() => this.kycPending());
  protected readonly goal = computed(() => this.today()?.daily_goal_cents ?? null);
  protected readonly goalPct = computed(() => {
    const g = this.goal();
    if (!g) return 0;
    return Math.min(100, Math.round(((this.today()?.earnings_cents ?? 0) / g) * 100));
  });
  protected readonly hasDemand = computed(() => (this.demand()?.zones ?? []).some((z) => z.orders_last_hour > 0));
  protected readonly suggestion = computed(() => (this.online() ? (this.demand()?.suggestion ?? null) : null));

  private get courierId(): number | null {
    return this.auth.me()?.courier_id ?? null;
  }

  constructor() {
    // Quando a pausa acaba e o app volta online sozinho, atualiza a tela.
    effect(() => {
      if (this.pauseSvc.resumedAt() > 0) void this.reloadStatus();
    });
    // A oferta aceita manda para a corrida; ao voltar, a lista de ativas se atualiza.
    effect(() => {
      if (!this.monitor.offer()) void this.reloadActives();
    });
  }

  async ngOnInit(): Promise<void> {
    await this.auth.loadMe();
    const id = this.courierId;
    if (!id) {
      void this.router.navigate(['/entrar']);
      return;
    }
    const [actives, profile] = await Promise.all([
      this.svc.activeDeliveries(id).catch(() => []),
      this.svc.profile(id),
    ]);
    if (profile) {
      this.online.set(profile.is_online ?? false);
      const until = profile.online_until ? new Date(profile.online_until) : null;
      this.onlineUntil.set(until);
      this.scheduleOfflineTimer(until);
      if (profile.is_online) this.locationSvc.start(id);
      if (profile.paused_until) this.pauseSvc.resumeIfNeeded(id, profile.paused_until);
    }
    this.actives.set(actives);
    this.initialLoading.set(false);
    void this.refreshLive();
    this.refreshTimer = setInterval(() => void this.refreshLive(), 60_000);
  }

  ngOnDestroy(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    if (this.onlineTimer) clearTimeout(this.onlineTimer);
  }

  /** Dia, demanda e posição: atualiza a cada minuto enquanto a tela está aberta. */
  private async refreshLive(): Promise<void> {
    const id = this.courierId;
    if (!id) return;
    const [today, demand, pos] = await Promise.all([this.v4.today(id), this.v4.demand(id), currentPosition()]);
    this.today.set(today);
    this.demand.set(demand);
    this.gpsOk.set(pos !== null);
    if (pos) this.me.set(pos);
  }

  private async reloadStatus(): Promise<void> {
    const id = this.courierId;
    if (!id) return;
    const profile = await this.svc.profile(id);
    if (!profile) return;
    this.online.set(profile.is_online);
    const until = profile.online_until ? new Date(profile.online_until) : null;
    this.onlineUntil.set(until);
    this.scheduleOfflineTimer(until);
    void this.refreshLive();
  }

  private async reloadActives(): Promise<void> {
    const id = this.courierId;
    if (!id || this.initialLoading()) return;
    this.actives.set(await this.svc.activeDeliveries(id).catch(() => this.actives()));
  }

  protected async setOnline(value: boolean): Promise<void> {
    this.error.set(null);
    if (value) {
      this.showOnlineModal.set(true);
      return;
    }
    this.pauseSvc.cancel();
    await this.applyAvailability(false, undefined);
  }

  protected cancelOnline(): void {
    this.showOnlineModal.set(false);
  }

  protected async confirmOnline(): Promise<void> {
    this.showOnlineModal.set(false);
    const [h, m] = this.onlineUntilTime().split(':').map(Number);
    const now = new Date();
    const until = new Date(now);
    until.setHours(h, m, 0, 0);
    // Horário já passou hoje → coloca no próximo dia. Senão, usa hoje.
    if (until <= now) until.setDate(until.getDate() + 1);
    this.pauseSvc.cancel();
    await this.applyAvailability(true, until.toISOString());
  }

  protected async pause15(): Promise<void> {
    const id = this.courierId;
    if (!id) return;
    this.busyToggle.set(true);
    try {
      await this.pauseSvc.pause(id, this.onlineUntil(), 15);
      this.online.set(false);
    } catch {
      this.error.set('Não deu para pausar agora. Tente de novo.');
    } finally {
      this.busyToggle.set(false);
    }
  }

  protected async endPause(): Promise<void> {
    const until = this.onlineUntil();
    this.pauseSvc.cancel();
    await this.applyAvailability(true, until && until > new Date() ? until.toISOString() : undefined);
  }

  private async applyAvailability(online: boolean, until?: string): Promise<void> {
    const id = this.courierId;
    if (!id) return;
    this.busyToggle.set(true);
    try {
      const res = await this.svc.setAvailability(id, online, until);
      this.online.set(res.is_online);
      const untilDate = res.online_until ? new Date(res.online_until) : null;
      this.onlineUntil.set(untilDate);
      this.scheduleOfflineTimer(untilDate);
      if (res.is_online) this.locationSvc.start(id);
      else this.locationSvc.stop();
    } catch {
      this.online.set(false);
      this.onlineUntil.set(null);
      this.scheduleOfflineTimer(null);
      this.locationSvc.stop();
      if (online) this.error.set('Não deu para ficar online agora. Confira a internet e tente de novo.');
    } finally {
      this.busyToggle.set(false);
      void this.refreshLive();
    }
  }

  private scheduleOfflineTimer(until: Date | null): void {
    if (this.onlineTimer) {
      clearTimeout(this.onlineTimer);
      this.onlineTimer = null;
    }
    if (!until) return;
    const delay = until.getTime() - Date.now();
    if (delay <= 0) {
      this.online.set(false);
      this.onlineUntil.set(null);
      return;
    }
    this.onlineTimer = setTimeout(() => {
      this.online.set(false);
      this.onlineUntil.set(null);
      this.locationSvc.stop();
    }, delay);
  }

  protected fmtOnlineUntil(): string {
    const d = this.onlineUntil();
    return d ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
  }

  protected goDocumentacao(): void {
    void this.router.navigate(['/entregador/perfil/documentacao']);
  }

  protected goActive(deliveryId: number): void {
    void this.router.navigate(['/entregador/entrega-ativa'], { queryParams: { deliveryId } });
  }
}
