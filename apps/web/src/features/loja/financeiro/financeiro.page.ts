import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ErrorStateComponent } from '@jaxego/shared/state';
import { formatCents } from '@jaxego/shared/util/money';
import {
  LojaInsightsService,
  competenciaAnterior,
  competenciaAtual,
  nomeDoMes,
  type FinanceiroResumo,
  type PlanoCusto,
} from '../balcao/loja-insights.service';
import { PontoViradaComponent } from '../balcao/ponto-virada.component';
import { LojaFinanceiroService, type Invoice } from './financeiro.service';

const STATUS_LABEL: Record<string, string> = {
  open: 'aberta',
  overdue: 'vencida',
  paid: 'paga',
};

/**
 * Loja · Financeiro e plano (layout v4). Mês corrente ou anterior, exportar CSV,
 * ponto de virada (avulso x assinatura) com projeção do mês, faturas e frete médio
 * por bairro. O detalhe da fatura, o saldo e a troca de plano continuam nas telas
 * próprias (links). Tokens apenas.
 */
@Component({
  selector: 'jx-loja-financeiro',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, PontoViradaComponent, ErrorStateComponent],
  templateUrl: './financeiro.page.html',
  styleUrl: './financeiro.page.scss',
})
export class LojaFinanceiroPage {
  private readonly insights = inject(LojaInsightsService);
  private readonly financeiro = inject(LojaFinanceiroService);

  protected readonly meses = (() => {
    const atual = competenciaAtual();
    return [atual, competenciaAnterior(atual)];
  })();
  protected readonly competencia = signal(this.meses[0]);
  protected readonly resumo = signal<FinanceiroResumo | null>(null);
  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly invoices = signal<Invoice[] | null>(null);
  protected readonly invoicesError = signal(false);
  protected readonly exporting = signal(false);
  protected readonly exportError = signal<string | null>(null);

  protected readonly nomeDoMes = nomeDoMes;
  protected readonly money = formatCents;

  protected readonly atual = computed<PlanoCusto | null>(
    () => this.resumo()?.plans.find((p) => p.is_current) ?? null,
  );

  /** A alternativa mostrada ao lado: a do ponto de virada, ou o primeiro plano pago. */
  protected readonly alternativa = computed<PlanoCusto | null>(() => {
    const r = this.resumo();
    if (!r) return null;
    const alvo = r.ponto_de_virada?.target_plan_code;
    return (
      r.plans.find((p) => p.code === alvo) ??
      r.plans.find((p) => !p.is_current && p.price_monthly_cents > 0) ??
      null
    );
  });

  protected readonly maxBairro = computed(() =>
    Math.max(1, ...(this.resumo()?.frete_por_bairro ?? []).map((f) => f.avg_price_cents)),
  );

  protected readonly ehMesCorrente = computed(() => this.competencia() === this.meses[0]);

  constructor() {
    void this.load();
    void this.loadInvoices();
  }

  protected escolher(comp: string): void {
    if (comp === this.competencia()) return;
    this.competencia.set(comp);
    void this.load();
  }

  protected async load(): Promise<void> {
    this.state.set('loading');
    try {
      this.resumo.set(await this.insights.resumo(this.competencia()));
      this.state.set('ready');
    } catch {
      this.state.set('error');
    }
  }

  private async loadInvoices(): Promise<void> {
    try {
      this.invoices.set(await this.financeiro.invoices());
      this.invoicesError.set(false);
    } catch {
      this.invoices.set([]);
      this.invoicesError.set(true);
    }
  }

  protected async exportar(): Promise<void> {
    this.exporting.set(true);
    this.exportError.set(null);
    try {
      await this.insights.exportCsv(this.competencia());
    } catch {
      this.exportError.set('Não foi possível gerar o CSV agora. Tente de novo.');
    } finally {
      this.exporting.set(false);
    }
  }

  protected periodo(inv: Invoice): string {
    const nome = nomeDoMes(inv.competence);
    return inv.status === 'open' ? `${nome}, em aberto` : nome;
  }

  protected statusLabel(inv: Invoice): string {
    return STATUS_LABEL[inv.status] ?? inv.status;
  }

  protected vencimento(inv: Invoice): string {
    return new Date(inv.due_at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  }

  protected projecaoTexto(): string {
    const r = this.resumo();
    const atual = this.atual();
    const alt = this.alternativa();
    if (!r || !atual) return '';
    const base = `entregas no ritmo atual.`;
    if (!alt) return `${base} Taxa prevista: ${formatCents(atual.cost_at_projection_cents)}.`;
    return `${base} ${atual.name} custaria ${formatCents(atual.cost_at_projection_cents)} de taxa; com ${alt.name}, ${formatCents(alt.cost_at_projection_cents)}.`;
  }
}
