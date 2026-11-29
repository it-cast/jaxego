import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export interface PessoaEntregador {
  id: number;
  nome: string;
  veiculo: string;
  placa: string | null;
  status: string;
  situacao: string;
  online: boolean;
  nota: number | null;
  avaliacoes: number;
  corridas_30d: number;
  aceite_mediana_s: number | null;
  zonas: string[];
}

export interface NotaSemanal {
  courier_id: number;
  semanas: { inicio: string; nota: number | null; avaliacoes: number }[];
}

export type DisputaEtapa = 'aberta' | 'ouvindo' | 'decidida' | 'recurso';

export interface DisputaCartao {
  id: number;
  delivery_id: number;
  courier_id: number;
  courier_nome: string;
  loja_nome: string;
  stage: DisputaEtapa;
  status: string;
  reason: string | null;
  decision: string | null;
  opened_at: string;
  vence_em: string;
}

/** Pessoas e disputas do admin da área (layout v4). Escopo vem do token. */
@Injectable({ providedIn: 'root' })
export class PessoasService {
  private readonly http = inject(HttpClient);

  entregadores(busca?: string): Promise<PessoaEntregador[]> {
    const params: Record<string, string> = {};
    if (busca?.trim()) params['busca'] = busca.trim();
    return firstValueFrom(
      this.http.get<PessoaEntregador[]>('/v1/admin/area/pessoas/entregadores', { params })
    );
  }

  notaSemanal(courierId: number): Promise<NotaSemanal> {
    return firstValueFrom(
      this.http.get<NotaSemanal>(`/v1/admin/area/pessoas/entregadores/${courierId}/nota-semanal`)
    );
  }

  quadro(): Promise<DisputaCartao[]> {
    return firstValueFrom(this.http.get<DisputaCartao[]>('/v1/admin/disputes/quadro'));
  }

  moverDisputa(id: number, stage: Exclude<DisputaEtapa, 'decidida'>): Promise<unknown> {
    return firstValueFrom(this.http.patch(`/v1/admin/disputes/${id}/stage`, { stage }));
  }

  decidirDisputa(id: number, outcome: 'procedente' | 'improcedente', note?: string): Promise<unknown> {
    return firstValueFrom(
      this.http.patch(`/v1/admin/disputes/${id}/decision`, { outcome, note: note ?? null })
    );
  }

  suspender(courierId: number, reason: string, prazoRecursoH: number): Promise<unknown> {
    return firstValueFrom(
      this.http.post('/v1/admin/suspensions', {
        subject_type: 'courier',
        subject_id: courierId,
        reason,
        prazo_recurso_h: prazoRecursoH,
      })
    );
  }
}
