import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export type RecipientNoteKind = 'vou_descer' | 'deixar_portaria';

/** Minimised public tracking payload (mirrors the server serializer — RN-013/RN-022). */
export interface PublicTracking {
  state: string;
  timeline: { state: string; at: string | null }[];
  eta_seconds: number | null;
  /** Minutos até o destino, só em ACEITA/COLETADA (layout v4). */
  eta_minutes?: number | null;
  merchant_name?: string | null;
  /** Código que o cliente diz ao entregador; só em COLETADA. */
  confirmation_code?: string | null;
  proof_method?: string | null;
  /** Recado já mandado ao entregador. */
  note?: RecipientNoteKind | null;
  can_send_note?: boolean;
  payment?: { receipt_method: string; amount_cents: number | null } | null;
  dropoff: { neighborhood_id: number; address?: string; number?: string; complement?: string };
  courier: {
    vehicle_type: string;
    vehicle_color?: string;
    vehicle_model?: string;
    vehicle_plate?: string;
  } | null;
  courier_position: (LatLngPoint & { updated_at?: string | null }) | null;
  store_position?: LatLngPoint | null;
  destination_position?: LatLngPoint | null;
}

export type PublicTrackingResult =
  | { ok: true; data: PublicTracking }
  | { ok: false; notFound: boolean };

/**
 * PublicTrackingService — fetches the token-only public tracker (tela 26). No auth.
 * A 404 surfaces as `notFound` so the page shows the "link inválido" state
 * (anti-enumeração — the copy never reveals whether the token existed). Any other
 * failure (sem rede, 5xx, 429) is `notFound: false`: the page keeps the last data and
 * shows the "sem sinal" notice instead of throwing the person out.
 */
@Injectable({ providedIn: 'root' })
export class PublicTrackingService {
  private readonly http = inject(HttpClient);

  async get(token: string): Promise<PublicTrackingResult> {
    try {
      const data = await firstValueFrom(
        this.http.get<PublicTracking>(`/v1/public/tracking/${encodeURIComponent(token)}`),
      );
      return { ok: true, data };
    } catch (err) {
      const notFound = err instanceof HttpErrorResponse && err.status === 404;
      return { ok: false, notFound };
    }
  }

  /** "Avise o entregador". Devolve false se não deu (a tela avisa e deixa tentar de novo). */
  async sendNote(token: string, kind: RecipientNoteKind): Promise<boolean> {
    try {
      await firstValueFrom(
        this.http.post(`/v1/public/tracking/${encodeURIComponent(token)}/note`, { kind }),
      );
      return true;
    } catch {
      return false;
    }
  }
}
