import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

/**
 * Leituras e ações do layout v4 do app do entregador (apps/api/app/couriers/v4.py e
 * scores/service.py). Tudo self-only; dinheiro em centavos. As leituras devolvem null
 * em erro para a tela seguir sem o bloco (o "novo" nunca derruba a tela antiga).
 */

export interface TodaySummary {
  deliveries: number;
  earnings_cents: number;
  online_since: string | null;
  online_minutes: number;
  per_hour_cents: number | null;
  daily_goal_cents: number | null;
  paused_until: string | null;
}

export interface DemandZone {
  zona_id: number;
  zona_nome: string;
  orders_last_hour: number;
  couriers_online: number;
  lat: number | null;
  lng: number | null;
  distance_m: number | null;
}

export interface DemandOut {
  zones: DemandZone[];
  suggestion: DemandZone | null;
}

export type RunsPeriod = 'today' | 'week' | 'month';

export interface RunItem {
  id: number;
  state: string;
  merchant_trade_name: string | null;
  neighborhood_name: string | null;
  distance_m: number | null;
  earned_cents: number;
  price_cents: number | null;
  payment_method: string;
  cancel_actor_type: string | null;
  collected: boolean;
  at: string | null;
}

export interface RunsOut {
  period: RunsPeriod;
  count: number;
  earnings_cents: number;
  items: RunItem[];
}

export interface WeekEarnings {
  days: { label: string; cents: number }[];
  total_cents: number;
  today_index: number;
  best_slot: {
    weekday: number;
    weekday_label: string;
    start_hour: number;
    end_hour: number;
    per_hour_cents: number;
  } | null;
}

export interface PriceSimulation {
  zona_id: number;
  zona_nome: string;
  preco_cents: number;
  position: number;
  total: number;
  median_cents: number | null;
  offers_7d: number;
  cheaper: { preco_cents: number; position: number } | null;
}

export interface ScoreComponentV4 {
  component: string;
  label: string;
  raw: number;
  weight: number;
  contribution: number;
  value: number;
  week_delta: number;
}

export interface ScoreV4 {
  score: number;
  level: 'probation' | 'bronze' | 'prata' | 'ouro' | 'diamante';
  level_label: string;
  week_delta: number;
  next_level: string | null;
  next_level_label: string | null;
  points_to_next: number;
  deliveries_in_window: number;
  components: ScoreComponentV4[];
  changes_text: string | null;
  avg_stars: number;
  total_ratings: number;
}

export interface OfferContext {
  delivery_id: number;
  to_pickup_m: number | null;
  total_m: number | null;
  per_km_cents: number | null;
  fits_route: { current_delivery_id: number; gap_m: number; minutes: number } | null;
}

export type PickupReason =
  | 'pronto_na_hora'
  | 'esperei_demais'
  | 'endereco_errado'
  | 'atendimento_bom'
  | 'pacote_mal_embalado';

export interface PickupRating {
  delivery_id: number;
  stars: number;
  reasons: PickupReason[];
}

export interface HelpResult {
  registered: boolean;
  contact_name: string | null;
  contact_phone_e164: string | null;
}

@Injectable({ providedIn: 'root' })
export class EntregadorV4Service {
  private readonly http = inject(HttpClient);

  private async safe<T>(p: Promise<T>): Promise<T | null> {
    try {
      return await p;
    } catch {
      return null;
    }
  }

  today(id: number): Promise<TodaySummary | null> {
    return this.safe(firstValueFrom(this.http.get<TodaySummary>(`/v1/couriers/${id}/today`)));
  }

  demand(id: number): Promise<DemandOut | null> {
    return this.safe(firstValueFrom(this.http.get<DemandOut>(`/v1/couriers/${id}/demand`)));
  }

  runs(id: number, period: RunsPeriod, opts: { withReturn?: boolean; q?: string } = {}): Promise<RunsOut | null> {
    const params: Record<string, string> = { period };
    if (opts.withReturn) params['with_return'] = 'true';
    if (opts.q) params['q'] = opts.q;
    return this.safe(firstValueFrom(this.http.get<RunsOut>(`/v1/couriers/${id}/runs`, { params })));
  }

  week(id: number): Promise<WeekEarnings | null> {
    return this.safe(firstValueFrom(this.http.get<WeekEarnings>(`/v1/couriers/${id}/earnings/week`)));
  }

  simulate(id: number, zonaId: number, precoCents: number): Promise<PriceSimulation | null> {
    return this.safe(
      firstValueFrom(
        this.http.get<PriceSimulation>(`/v1/couriers/${id}/pricing/simulate`, {
          params: { zona_id: zonaId, preco_cents: precoCents },
        }),
      ),
    );
  }

  score(id: number): Promise<ScoreV4 | null> {
    return this.safe(firstValueFrom(this.http.get<ScoreV4>(`/v1/couriers/${id}/score`)));
  }

  offerContext(id: number, deliveryId: number): Promise<OfferContext | null> {
    return this.safe(
      firstValueFrom(this.http.get<OfferContext>(`/v1/couriers/${id}/offers/${deliveryId}/context`)),
    );
  }

  /** Pausa (fica offline). Lança em erro para a tela avisar. */
  pause(id: number, minutes = 15): Promise<{ is_online: boolean; paused_until: string; online_until: string | null }> {
    return firstValueFrom(
      this.http.post<{ is_online: boolean; paused_until: string; online_until: string | null }>(
        `/v1/couriers/${id}/pause`,
        { minutes },
      ),
    );
  }

  pickupRating(id: number, deliveryId: number): Promise<PickupRating | null> {
    return this.safe(
      firstValueFrom(this.http.get<PickupRating | null>(`/v1/couriers/${id}/deliveries/${deliveryId}/pickup-rating`)),
    );
  }

  ratePickup(id: number, deliveryId: number, stars: number, reasons: PickupReason[]): Promise<PickupRating> {
    return firstValueFrom(
      this.http.post<PickupRating>(`/v1/couriers/${id}/deliveries/${deliveryId}/pickup-rating`, { stars, reasons }),
    );
  }

  help(id: number, body: { delivery_id?: number | null; lat?: number | null; lng?: number | null }): Promise<HelpResult> {
    return firstValueFrom(this.http.post<HelpResult>(`/v1/couriers/${id}/help`, body));
  }

  /** Comprovação por código do cliente (contrato da frente D). */
  confirmCode(deliveryId: number, code: string): Promise<unknown> {
    return firstValueFrom(this.http.post(`/v1/courier/deliveries/${deliveryId}/confirm-code`, { code }));
  }

  /** Campos do perfil que o próprio entregador edita (DEC-007). */
  updateExtras(
    id: number,
    data: Partial<{
      vehicle_model: string | null;
      vehicle_color: string | null;
      emergency_contact_name: string | null;
      emergency_contact_phone_e164: string | null;
      whatsapp_opt_in: boolean;
      daily_goal_cents: number | null;
    }>,
  ): Promise<boolean> {
    return firstValueFrom(this.http.patch(`/v1/couriers/${id}/profile`, data)).then(
      () => true,
      () => false,
    );
  }
}

// ---------------------------------------------------------------------------
// Formatação compartilhada pelas telas v4
// ---------------------------------------------------------------------------
export function brl(cents: number | null | undefined, opts: { sign?: boolean; noCents?: boolean } = {}): string {
  if (cents === null || cents === undefined) return '—';
  const v = cents / 100;
  const txt = v.toLocaleString('pt-BR', {
    minimumFractionDigits: opts.noCents ? 0 : 2,
    maximumFractionDigits: opts.noCents ? 0 : 2,
  });
  return `${opts.sign && cents > 0 ? '+' : ''}R$ ${txt}`;
}

export function km(m: number | null | undefined): string {
  if (m === null || m === undefined) return '—';
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  return `${(m / 1000).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;
}

export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function hhmm(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

/** "hoje, 20:24" / "ontem, 20:10" / "21/11, 20:10" */
export function whenShort(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const t = hhmm(iso);
  if (d.toDateString() === today.toDateString()) return `hoje, ${t}`;
  if (d.toDateString() === yesterday.toDateString()) return `ontem, ${t}`;
  return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}, ${t}`;
}

export function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = 6371000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dp = toRad(b.lat - a.lat);
  const dl = toRad(b.lng - a.lng);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
}
