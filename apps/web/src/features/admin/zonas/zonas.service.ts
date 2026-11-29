import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export interface Zona {
  id: number;
  area_id: number;
  name: string;
  boundary: object | null;
  created_at: string;
  piso_cents?: number | null;
  archived_at?: string | null;
}

export interface ZonaCobertura {
  zona_id: number;
  total: number;
  online: number;
}

export interface ZonaPrecos {
  zona_id: number;
  piso_cents: number | null;
  entregadores: number;
  menor_cents: number | null;
  mediana_cents: number | null;
  maior_cents: number | null;
}

export interface ZonaSimulacao {
  zona_id: number;
  zona: string;
  piso_atual_cents: number | null;
  piso_simulado_cents: number;
  atendem_hoje: number;
  sobem: { id: number; nome: string; preco_cents: number }[];
  atraidos: { id: number; nome: string; mediana_cents: number }[];
}

export interface ZonaCreate {
  name: string;
  boundary?: object | null;
}

export interface ZonaUpdate {
  name?: string;
  boundary?: object | null;
}

@Injectable({ providedIn: 'root' })
export class AdminZonasService {
  private readonly http = inject(HttpClient);

  async list(): Promise<Zona[]> {
    return firstValueFrom(this.http.get<Zona[]>('/v1/admin/area/zonas'));
  }

  async create(body: ZonaCreate): Promise<Zona> {
    return firstValueFrom(this.http.post<Zona>('/v1/admin/area/zonas', body));
  }

  async update(id: number, body: ZonaUpdate): Promise<Zona> {
    return firstValueFrom(this.http.patch<Zona>(`/v1/admin/area/zonas/${id}`, body));
  }

  async cobertura(): Promise<ZonaCobertura[]> {
    return firstValueFrom(this.http.get<ZonaCobertura[]>('/v1/admin/area/zonas/cobertura'));
  }

  async precos(id: number): Promise<ZonaPrecos> {
    return firstValueFrom(this.http.get<ZonaPrecos>(`/v1/admin/area/zonas/${id}/precos`));
  }

  async simular(id: number, pisoCents: number): Promise<ZonaSimulacao> {
    return firstValueFrom(
      this.http.get<ZonaSimulacao>(`/v1/admin/area/zonas/${id}/simular`, {
        params: { piso_cents: String(pisoCents) },
      })
    );
  }

  async setPiso(id: number, pisoCents: number): Promise<Zona> {
    return firstValueFrom(
      this.http.put<Zona>(`/v1/admin/area/zonas/${id}/piso`, { piso_cents: pisoCents })
    );
  }

  async arquivar(id: number, arquivada: boolean): Promise<Zona> {
    return firstValueFrom(
      this.http.post<Zona>(`/v1/admin/area/zonas/${id}/arquivar`, { arquivada })
    );
  }

  async juntar(zonaA: number, zonaB: number, nome: string | null): Promise<Zona> {
    return firstValueFrom(
      this.http.post<Zona>('/v1/admin/area/zonas/juntar', {
        zona_a: zonaA,
        zona_b: zonaB,
        nome: nome || null,
      })
    );
  }

  /** Corta a zona por uma linha; `linha` em [lat, lng] (vira GeoJSON lng,lat). */
  async dividir(id: number, linha: [number, number][], nomeA: string, nomeB: string): Promise<Zona[]> {
    return firstValueFrom(
      this.http.post<Zona[]>(`/v1/admin/area/zonas/${id}/dividir`, {
        linha: { type: 'LineString', coordinates: linha.map(([lat, lng]) => [lng, lat]) },
        nome_a: nomeA,
        nome_b: nomeB,
      })
    );
  }

  async remove(id: number): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`/v1/admin/area/zonas/${id}`));
  }
}
