import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  ViewChild,
} from '@angular/core';
import { loadLeaflet } from '@jaxego/core/map/leaflet-loader';
import { MAP_DEFAULT_CENTER } from '@jaxego/core/map/map-tiles';
import { brandPinIcon, brandTileLayer, onThemeChange } from '@jaxego/core/map/map-theme';
import type { DemandZone } from './v4.service';

export interface MapPoint {
  lat: number;
  lng: number;
}

export interface RouteStop extends MapPoint {
  label: string;
  kind: 'courier' | 'store' | 'destination';
}

/**
 * Mapa como chão (layout v4). Dois usos:
 *  - Rua: posição do entregador + "onde tem pedido agora" (círculo por zona, maior e mais
 *    forte quanto mais pedidos na última hora por entregador online) com o rótulo "4 pedidos".
 *  - Corrida ativa: você → A (coleta) → B (destino), com a linha do trajeto.
 * Cores lidas dos tokens em tempo de execução (nada de hex), repinta ao trocar o tema.
 */
@Component({
  selector: 'jx-rua-map',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div #el class="jx-rua-map" role="img" [attr.aria-label]="ariaLabel"></div>`,
  styles: [
    `
      :host { display: block; width: 100%; height: 100%; }
      .jx-rua-map { width: 100%; height: 100%; min-height: inherit; background: var(--surface-sunken); }
      :host ::ng-deep .jx-rua-label {
        display: inline-flex; align-items: center; justify-content: center; white-space: nowrap;
        height: 28px; padding: 0 8px; border-radius: 14px; border: 2px solid var(--surface-elevated);
        background: var(--brand); color: var(--brand-contrast);
        font: 700 12px var(--jx-font-mono); transform: translate(-50%, -50%); box-sizing: border-box;
      }
      :host ::ng-deep .jx-rua-label--ink { background: var(--text); color: var(--surface-elevated); }
      :host ::ng-deep .jx-rua-label--ok { background: var(--success); color: var(--on-color); }
      :host ::ng-deep .leaflet-control-attribution { font-size: 9px; }
    `,
  ],
})
export class RuaMapComponent implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('el') el!: ElementRef<HTMLDivElement>;
  @Input() me: MapPoint | null = null;
  @Input() zones: DemandZone[] = [];
  /** Corrida ativa: paradas e trajeto (substitui a demanda). */
  @Input() stops: RouteStop[] = [];
  @Input() ariaLabel = 'Mapa';

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private L: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private map: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private layer: any = null;
  private fitted = false;
  private destroyed = false;
  private unwatch: (() => void) | null = null;

  async ngAfterViewInit(): Promise<void> {
    this.L = await loadLeaflet();
    if (this.destroyed) return;
    const c = this.me ?? this.stops[0] ?? null;
    this.map = this.L.map(this.el.nativeElement, { zoomControl: false, attributionControl: true }).setView(
      c ? [c.lat, c.lng] : MAP_DEFAULT_CENTER,
      14,
    );
    brandTileLayer(this.L).addTo(this.map);
    this.draw();
    this.unwatch = onThemeChange(() => this.draw());
    // O mapa nasce dentro de um flex: recalcula o tamanho depois do layout.
    setTimeout(() => this.map?.invalidateSize(), 50);
  }

  ngOnChanges(): void {
    if (this.map) this.draw();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.unwatch?.();
    this.map?.remove();
    this.map = null;
  }

  private css(name: string): string {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  private label(text: string, mod = ''): unknown {
    return this.L.divIcon({
      className: '',
      html: `<span class="jx-rua-label ${mod}">${text.replace(/[<>&]/g, '')}</span>`,
      iconSize: [0, 0],
    });
  }

  private draw(): void {
    const L = this.L;
    if (!L || !this.map) return;
    this.layer?.remove();
    this.layer = L.featureGroup();
    const brand = this.css('--brand-vivid') || this.css('--brand');
    const ink = this.css('--text');

    if (this.stops.length) {
      const pts = this.stops.map((s) => [s.lat, s.lng]);
      if (pts.length > 1) {
        L.polyline(pts, { color: ink, weight: 4, opacity: 0.9, lineJoin: 'round' }).addTo(this.layer);
      }
      for (const s of this.stops) {
        const mod = s.kind === 'courier' ? '' : s.kind === 'destination' ? 'jx-rua-label--ok' : 'jx-rua-label--ink';
        L.marker([s.lat, s.lng], { icon: this.label(s.label, mod), keyboard: false, interactive: false }).addTo(
          this.layer,
        );
      }
    } else {
      const max = Math.max(1, ...this.zones.map((z) => z.orders_last_hour / (z.couriers_online + 1)));
      for (const z of this.zones) {
        if (z.lat === null || z.lng === null || z.orders_last_hour <= 0) continue;
        const heat = z.orders_last_hour / (z.couriers_online + 1) / max;
        L.circle([z.lat, z.lng], {
          radius: 250 + 550 * heat,
          stroke: false,
          fillColor: brand,
          fillOpacity: 0.14 + 0.18 * heat,
          interactive: false,
        }).addTo(this.layer);
        const n = z.orders_last_hour;
        L.marker([z.lat, z.lng], {
          icon: this.label(`${n} pedido${n === 1 ? '' : 's'}`),
          keyboard: false,
          interactive: false,
        }).addTo(this.layer);
      }
      if (this.me) {
        L.marker([this.me.lat, this.me.lng], { icon: brandPinIcon(L, 'courier'), keyboard: false }).addTo(this.layer);
      }
    }
    this.layer.addTo(this.map);
    if (!this.fitted && this.layer.getLayers().length > 1) {
      this.map.fitBounds(this.layer.getBounds(), { padding: [48, 48], maxZoom: 15 });
      this.fitted = true;
    } else if (!this.fitted && this.me) {
      this.map.setView([this.me.lat, this.me.lng], 14);
    }
  }
}
