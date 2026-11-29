import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

/** Uma entrega na régua do turno (GET /v1/merchants/me/turno). */
export interface TurnoItem {
  id: number;
  public_token: string;
  reference_number: string | null;
  state: string;
  courier_name: string | null;
  neighborhood_name: string | null;
  price_cents: number | null;
  created_at: string | null;
  scheduled_at: string | null;
  accepted_at: string | null;
  collected_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
}

export interface UltimaEntrega {
  id: number;
  dropoff_address: string;
  dropoff_number: string | null;
  dropoff_neighborhood_id: number;
  neighborhood_name: string | null;
  recipient_name: string | null;
  created_at: string | null;
}

export interface Turno {
  day_start: string;
  day_end: string;
  now: string;
  items: TurnoItem[];
  couriers_online: number;
  last_delivery: UltimaEntrega | null;
  store_lat: number | null;
  store_lng: number | null;
}

export interface PlanoCusto {
  code: string;
  name: string;
  price_monthly_cents: number;
  fee_per_delivery_cents: number;
  cost_at_count_cents: number;
  cost_at_projection_cents: number;
  is_current: boolean;
}

export interface PontoDeVirada {
  current_plan_code: string;
  target_plan_code: string;
  target_plan_name: string;
  target_price_monthly_cents: number;
  current_fee_per_delivery_cents: number;
  break_even_count: number;
  remaining: number;
  reached: boolean;
}

export interface FretePorBairro {
  neighborhood_id: number;
  neighborhood_name: string;
  deliveries: number;
  avg_price_cents: number;
}

export interface FinanceiroResumo {
  competencia: string;
  deliveries: number;
  fee_total_cents: number;
  freight_total_cents: number;
  days_elapsed: number;
  days_in_month: number;
  projected_deliveries: number;
  projected_fee_cents: number;
  plans: PlanoCusto[];
  ponto_de_virada: PontoDeVirada | null;
  frete_por_bairro: FretePorBairro[];
}

/** Leituras agregadas da loja para o layout v4 (balcão e financeiro). */
@Injectable({ providedIn: 'root' })
export class LojaInsightsService {
  private readonly http = inject(HttpClient);

  turno(): Promise<Turno> {
    return firstValueFrom(this.http.get<Turno>('/v1/merchants/me/turno'));
  }

  resumo(competencia?: string): Promise<FinanceiroResumo> {
    let params = new HttpParams();
    if (competencia) params = params.set('competencia', competencia);
    return firstValueFrom(
      this.http.get<FinanceiroResumo>('/v1/merchants/me/financeiro/resumo', { params }),
    );
  }

  /** Baixa o CSV do mês (o token vai pelo interceptor do HttpClient). */
  async exportCsv(competencia: string): Promise<void> {
    const blob = await firstValueFrom(
      this.http.get('/v1/merchants/me/financeiro/export.csv', {
        params: new HttpParams().set('competencia', competencia),
        responseType: 'blob',
      }),
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jaxego-financeiro-${competencia}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** "2026-11" do mês corrente, no fuso do navegador. */
export function competenciaAtual(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function competenciaAnterior(comp: string): string {
  const [y, m] = comp.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return competenciaAtual(d);
}

const MESES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];

export function nomeDoMes(comp: string): string {
  const m = Number(comp.split('-')[1]);
  return MESES[m - 1] ?? comp;
}
