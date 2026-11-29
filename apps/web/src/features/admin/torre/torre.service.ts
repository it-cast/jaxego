import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export interface TorreCourier {
  id: number;
  nome: string;
  veiculo: string;
  em_corrida: boolean;
  lat: number | null;
  lng: number | null;
  posicao_em: string | null;
}

export interface TorreDestino {
  delivery_id: number;
  lat: number;
  lng: number;
  state: string;
}

export interface TorreZona {
  id: number;
  nome: string;
  boundary: { type: string; coordinates: number[][][] } | null;
  entregadores: number;
  online: number;
}

export type PrecisaTipo =
  | 'entrega_parada'
  | 'cadastros'
  | 'disputa'
  | 'recurso'
  | 'zona_sem_cobertura';

export interface PrecisaItem {
  tipo: PrecisaTipo;
  severidade: 'alta' | 'media' | 'baixa';
  titulo: string;
  detalhe: string;
  delivery_id?: number;
  dispute_id?: number;
  appeal_id?: number;
  zona_id?: number;
  minutos?: number;
  quantidade?: number;
  vence_em?: string;
}

export interface FaixaHora {
  hora: number;
  pedidos: number;
  online: number;
  razao: number;
}

export interface Torre {
  agora: string;
  numeros: {
    online: number;
    em_corrida: number;
    entregas_hoje: number;
    mediana_aceite_s: number | null;
  };
  entregadores: TorreCourier[];
  destinos: TorreDestino[];
  zonas: TorreZona[];
  precisa: PrecisaItem[];
  faixa: FaixaHora[];
}

export interface ReplayPos {
  id: number;
  lat: number;
  lng: number;
  em_corrida: boolean;
}

export interface Replay {
  dia: string;
  de: string;
  ate: string;
  passo_s: number;
  nomes: Record<string, string>;
  quadros: { t: string; entregadores: ReplayPos[] }[];
}

/** Torre de controle do admin da área (layout v4). Escopo vem do token. */
@Injectable({ providedIn: 'root' })
export class TorreService {
  private readonly http = inject(HttpClient);

  torre(): Promise<Torre> {
    return firstValueFrom(this.http.get<Torre>('/v1/admin/area/torre'));
  }

  replay(dia: string, de: number, ate: number): Promise<Replay> {
    return firstValueFrom(
      this.http.get<Replay>('/v1/admin/area/torre/replay', {
        params: { dia, de: String(de), ate: String(ate) },
      })
    );
  }

  redespachar(deliveryId: number): Promise<{ delivery_id: number; enfileirada: boolean }> {
    return firstValueFrom(
      this.http.post<{ delivery_id: number; enfileirada: boolean }>(
        `/v1/admin/area/entregas/${deliveryId}/redespachar`,
        {}
      )
    );
  }
}
