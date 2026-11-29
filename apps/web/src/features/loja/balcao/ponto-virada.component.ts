import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { formatCents } from '@jaxego/shared/util/money';
import type { FinanceiroResumo } from './loja-insights.service';

/**
 * Ponto de virada (layout v4): em quantas entregas no mês a assinatura passa a
 * sair mais barata que a taxa por entrega do plano atual. `compact` é o cartão
 * do balcão; o completo (financeiro) mostra a régua com a marca do ponto.
 */
@Component({
  selector: 'jx-ponto-virada',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    @if (pv(); as pv) {
      <section class="jx-pv" [class.jx-pv--compact]="compact()" aria-labelledby="jx-pv-t">
        <div class="jx-pv__head">
          <h2 id="jx-pv-t" class="jx-pv__title">Ponto de virada</h2>
          @if (!compact()) {
            <span class="jx-pv__sp"></span>
            <span class="jx-pv__sub">{{ frase() }}</span>
          }
        </div>
        @if (compact()) {
          <p class="jx-pv__text">{{ frase() }}</p>
        }
        <div
          class="jx-pv__bar"
          role="meter"
          aria-label="Entregas do mês até o ponto de virada"
          [attr.aria-valuenow]="count()"
          aria-valuemin="0"
          [attr.aria-valuemax]="escala()"
        >
          <div class="jx-pv__fill" [style.width.%]="fillPct()"></div>
          @if (!compact()) {
            <span class="jx-pv__mark" [style.left.%]="markPct()" aria-hidden="true"></span>
          }
        </div>
        @if (!compact()) {
          <div class="jx-pv__scale">
            <span class="jx-pv__mono">{{ count() }} entregas, {{ money(resumo()!.fee_total_cents) }} de taxa</span>
            <span class="jx-pv__sp"></span>
            <span class="jx-pv__mono">{{ pv.break_even_count }} entregas = {{ money(pv.current_fee_per_delivery_cents * pv.break_even_count) }}</span>
            <span class="jx-pv__sp"></span>
            <span class="jx-pv__mono jx-pv__muted">{{ escala() }}</span>
          </div>
        } @else {
          <a class="jx-pv__link" routerLink="/loja/financeiro">Comparar avulso e assinatura</a>
        }
      </section>
    }
  `,
  styleUrl: './ponto-virada.component.scss',
})
export class PontoViradaComponent {
  readonly resumo = input<FinanceiroResumo | null>(null);
  readonly compact = input(false);

  protected readonly pv = computed(() => this.resumo()?.ponto_de_virada ?? null);
  protected readonly count = computed(() => this.resumo()?.deliveries ?? 0);
  protected readonly escala = computed(() => {
    const pv = this.pv();
    if (!pv) return 1;
    return Math.max(Math.ceil((pv.break_even_count * 1.25) / 5) * 5, this.count());
  });
  protected readonly fillPct = computed(() => Math.min(100, (this.count() / this.escala()) * 100));
  protected readonly markPct = computed(() => {
    const pv = this.pv();
    return pv ? (pv.break_even_count / this.escala()) * 100 : 0;
  });

  protected readonly frase = computed(() => {
    const pv = this.pv();
    if (!pv) return '';
    const fee = formatCents(pv.current_fee_per_delivery_cents);
    const preco = formatCents(pv.target_price_monthly_cents);
    if (pv.reached) {
      return `Com ${this.count()} entregas este mês, a assinatura de ${preco} já sai mais barata que ${fee} por entrega.`;
    }
    if (this.compact()) {
      return `${this.count()} entregas avulsas este mês. Na ${pv.break_even_count}ª, a assinatura de ${preco} sai mais barata que a taxa de ${fee} por entrega.`;
    }
    return `faltam ${pv.remaining} ${pv.remaining === 1 ? 'entrega' : 'entregas'} para a assinatura compensar`;
  });

  protected money(c: number): string {
    return formatCents(c);
  }
}
