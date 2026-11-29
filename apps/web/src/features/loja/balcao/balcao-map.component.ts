import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  ViewChild,
  ViewEncapsulation,
  effect,
  input,
  signal,
} from '@angular/core';
import { loadLeaflet } from '@jaxego/core/map/leaflet-loader';
import { MAP_DEFAULT_CENTER } from '@jaxego/core/map/map-tiles';
import { brandTileLayer } from '@jaxego/core/map/map-theme';

export interface BalcaoPin {
  lat: number;
  lng: number;
  label: string;
  kind: 'store' | 'courier' | 'destination';
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * Mapa do balcão (layout v4: "o mapa como chão"). Pinos com rótulo — loja (escuro),
 * entregador (tangerina) e destino (verde) — e enquadramento automático. Cores vêm
 * do CSS (tokens); o conteúdo projetado vira as caixas sobre o mapa.
 */
@Component({
  selector: 'jx-balcao-map',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="jx-bmap" [attr.aria-label]="ariaLabel()" role="img">
      <div #host class="jx-bmap__host"></div>
      @if (!ready()) {
        <div class="jx-bmap__placeholder" aria-hidden="true">Carregando mapa…</div>
      }
      <div class="jx-bmap__overlay"><ng-content /></div>
    </div>
  `,
  styleUrl: './balcao-map.component.scss',
})
export class BalcaoMapComponent implements AfterViewInit, OnDestroy {
  readonly pins = input<BalcaoPin[]>([]);
  readonly ariaLabel = input('Mapa das entregas em andamento');

  @ViewChild('host', { static: true }) private readonly host!: ElementRef<HTMLDivElement>;

  protected readonly ready = signal(false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private L: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private map: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private layer: any = null;
  private destroyed = false;
  private lastKey = '';

  constructor() {
    effect(() => {
      const pins = this.pins();
      if (this.ready()) this.draw(pins);
    });
  }

  ngAfterViewInit(): void {
    void this.init();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.map?.remove();
  }

  private async init(): Promise<void> {
    const L = await loadLeaflet();
    if (this.destroyed) return;
    this.L = L;
    this.map = L.map(this.host.nativeElement, {
      zoomControl: true,
      attributionControl: true,
      scrollWheelZoom: false,
    }).setView(MAP_DEFAULT_CENTER, 14);
    this.map.zoomControl.setPosition('bottomright');
    brandTileLayer(L).addTo(this.map);
    this.layer = L.layerGroup().addTo(this.map);
    this.ready.set(true);
  }

  private draw(pins: BalcaoPin[]): void {
    const L = this.L;
    if (!L || !this.layer) return;
    this.layer.clearLayers();
    const pts: [number, number][] = [];
    for (const p of pins) {
      const icon = L.divIcon({
        className: '',
        html: `<span class="jx-bmap-pin jx-bmap-pin--${p.kind}">${escapeHtml(p.label)}</span>`,
        iconSize: null,
      });
      L.marker([p.lat, p.lng], { icon, keyboard: false, title: p.label }).addTo(this.layer);
      pts.push([p.lat, p.lng]);
    }
    // Reenquadra só quando o conjunto de pinos muda de verdade (não a cada polling).
    const key = pins.map((p) => `${p.label}:${p.lat.toFixed(3)},${p.lng.toFixed(3)}`).join('|');
    if (key === this.lastKey) return;
    this.lastKey = key;
    if (pts.length === 1) this.map.setView(pts[0], 15);
    else if (pts.length > 1) this.map.fitBounds(pts, { padding: [48, 48], maxZoom: 16 });
  }
}
