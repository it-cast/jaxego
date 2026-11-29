import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { DotsLoaderComponent } from '@jaxego/shared/components';
import { Balance, SaldoService } from '../saldo/saldo.service';
import {
  brl,
  whenShort,
  EntregadorV4Service,
  type RunItem,
  type WeekEarnings,
} from '../v4/v4.service';

/**
 * Ganhos e saque (wireframe v4 E-Ganhos.html): disponível para saque em destaque,
 * "100% do frete é seu", Sacar por Pix e Extrato; a semana em barras (melhor dia em
 * verde, hoje em escuro), o melhor horário das últimas 4 semanas e as corridas de hoje.
 * O saque em si (confirmação, mínimo do servidor) continua na tela de extrato.
 */
@Component({
  selector: 'jx-entregador-ganhos',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonContent, RouterLink, DotsLoaderComponent],
  template: `
    <ion-content>
      <div class="v4-screen">
        <h1 class="v4-h1">Ganhos</h1>

        <div class="v4-card">
          <span class="v4-sm v4-muted">Disponível para saque</span>
          @if (balance(); as b) {
            <span class="v4-huge v4-gain">{{ brl(b.balance_cents) }}</span>
          } @else if (loading()) {
            <jx-dots-loader />
          } @else {
            <span class="v4-sm v4-muted">Saldo indisponível agora.</span>
          }
          <span class="v4-sm v4-muted">100% do frete é seu. O Jaxegô não desconta nada.</span>
          <div class="v4-row">
            <a
              class="v4-btn v4-btn--primary v4-btn--xl v4-btn--flex"
              routerLink="/entregador/ganhos/extrato"
              [queryParams]="{ sacar: 1 }"
              [attr.aria-disabled]="!canWithdraw()"
            >Sacar por Pix</a>
            <a class="v4-btn v4-btn--xl" routerLink="/entregador/ganhos/extrato">Extrato</a>
          </div>
          @if (balance(); as b) {
            <span class="v4-sm v4-muted">Saque manual a partir de {{ brl(b.minimum_cents) }}. O frete pago em dinheiro ou Pix direto do cliente já fica com você.</span>
          }
        </div>

        <div class="v4-card">
          <div class="v4-row">
            <span class="v4-title">Esta semana</span>
            <span class="v4-spacer"></span>
            <span class="v4-mono v4-title">{{ brl(week()?.total_cents ?? 0) }}</span>
          </div>
          @if (week(); as w) {
            <div class="v4-bars" role="img" [attr.aria-label]="chartLabel()">
              @for (d of w.days; track d.label; let i = $index) {
                <span
                  [style.height.%]="barHeight(d.cents)"
                  [class.is-best]="i === bestDay() && d.cents > 0"
                  [class.is-today]="i === w.today_index && i !== bestDay()"
                ></span>
              }
            </div>
            <div class="v4-bars-legend v4-sm v4-muted v4-mono" aria-hidden="true">
              @for (d of w.days; track d.label) {
                <span>{{ d.label }}</span>
              }
            </div>
            @if (w.best_slot; as s) {
              <span class="v4-sm">
                Seu melhor horário: {{ s.weekday_label }}, das {{ s.start_hour }}h às {{ s.end_hour }}h,
                <span class="v4-mono v4-title">{{ brl(s.per_hour_cents, { noCents: true }) }} por hora</span>
              </span>
            } @else {
              <span class="v4-sm v4-muted">Com mais corridas, mostramos aqui o seu melhor horário.</span>
            }
          }
        </div>

        <div class="v4-col v4-col--tight">
          <span class="v4-label">Hoje</span>
          @for (it of todayRuns(); track it.id) {
            <div class="v4-list-row jx-ganhos__row">
              <span class="v4-col v4-col--tight v4-grow">
                <span><span class="v4-mono">#{{ it.id }}</span> {{ it.neighborhood_name ?? it.merchant_trade_name }}</span>
                <span class="v4-sm v4-muted">{{ whenShort(it.at) }}@if (it.payment_method === 'direct' && it.price_cents) {, frete recebido direto}</span>
              </span>
              <span class="v4-mono v4-title v4-gain">{{ brl(it.earned_cents, { sign: true }) }}</span>
            </div>
          } @empty {
            <p class="v4-sm v4-muted">Nenhuma corrida hoje ainda.</p>
          }
        </div>
      </div>
    </ion-content>
  `,
  styles: [`.jx-ganhos__row { cursor: default; }`],
})
export class EntregadorGanhosPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly saldo = inject(SaldoService);
  private readonly v4 = inject(EntregadorV4Service);

  protected readonly loading = signal(true);
  protected readonly balance = signal<Balance | null>(null);
  protected readonly week = signal<WeekEarnings | null>(null);
  protected readonly todayRuns = signal<RunItem[]>([]);
  protected readonly brl = brl;
  protected readonly whenShort = whenShort;

  protected readonly canWithdraw = computed(() => {
    const b = this.balance();
    return !!b && b.balance_cents >= b.minimum_cents && b.balance_cents > 0;
  });

  private readonly max = computed(() => Math.max(1, ...(this.week()?.days ?? []).map((d) => d.cents)));

  protected readonly bestDay = computed(() => {
    const days = this.week()?.days ?? [];
    let best = -1;
    let v = 0;
    days.forEach((d, i) => {
      if (d.cents > v) {
        v = d.cents;
        best = i;
      }
    });
    return best;
  });

  protected readonly chartLabel = computed(() => {
    const w = this.week();
    const i = this.bestDay();
    if (!w || i < 0) return 'Ganhos por dia: nenhuma corrida nesta semana';
    return `Ganhos por dia: ${w.days[i].label} foi o melhor dia, com ${brl(w.days[i].cents)}`;
  });

  protected barHeight(cents: number): number {
    return Math.max(4, Math.round((cents / this.max()) * 100));
  }

  async ngOnInit(): Promise<void> {
    await this.auth.loadMe();
    const id = this.auth.me()?.courier_id;
    const [balance, week, runs] = await Promise.all([
      this.saldo.balance().catch(() => null),
      id ? this.v4.week(id) : Promise.resolve(null),
      id ? this.v4.runs(id, 'today') : Promise.resolve(null),
    ]);
    this.balance.set(balance);
    this.week.set(week);
    this.todayRuns.set((runs?.items ?? []).filter((r) => r.earned_cents > 0));
    this.loading.set(false);
  }
}
