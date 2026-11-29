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
  output,
} from '@angular/core';
import { loadLeaflet } from '@jaxego/core/map/leaflet-loader';
import { MAP_DEFAULT_CENTER } from '@jaxego/core/map/map-tiles';
import {
  brandTileLayer,
  onThemeChange,
  readMapPalette,
  referenceZoneStyle,
  zoneColor,
} from '@jaxego/core/map/map-theme';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let L: any;

export interface MapaZona {
  id: number;
  nome: string;
  boundary: { type: string; coordinates: number[][][] } | null;
  /** Texto do pino da zona (ex.: "Centro, 8"). Sem ele, o pino não aparece. */
  rotulo?: string;
  /** Zona destacada como sem cobertura (pino vazado em vermelho). */
  alerta?: boolean;
  selecionada?: boolean;
}

export interface MapaPessoa {
  id: number;
  nome: string;
  lat: number;
  lng: number;
  emCorrida: boolean;
}

export interface MapaDestino {
  id: number;
  lat: number;
  lng: number;
}

/**
 * Mapa da torre e das zonas (layout v4): o mapa é o chão da tela. Zonas como
 * polígonos coloridos com pino de rótulo; entregadores como pílulas com o primeiro
 * nome (tangerina = em corrida, azul-noite = livre); destino como pílula verde.
 * Cores vêm dos tokens (`--map-*`, `--brand`, `--text`, `--success`, `--error`) lidos
 * em runtime e o mapa segue o tema. Sem hex.
 */
@Component({
  selector: 'jx-torre-map',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="jx-tmap">
      <div
        #el
        class="jx-tmap__map"
        role="img"
        [attr.aria-label]="ariaLabel()"
      ></div>
      <ng-content />
    </div>
  `,
  styles: [
    `
      jx-torre-map { display: block; height: 100%; }
      .jx-tmap {
        position: relative;
        height: 100%;
        min-height: inherit;
        border-radius: var(--jx-radius-lg);
        border: 1px solid var(--border);
        overflow: hidden;
        background: var(--surface-sunken);
      }
      .jx-tmap__map { position: absolute; inset: 0; z-index: 0; }
      .jx-tpin-host { background: none; border: 0; }
      .jx-tpin {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transform: translate(-50%, -50%);
        min-width: 28px;
        height: 28px;
        padding: 0 8px;
        border-radius: var(--jx-radius-full);
        border: 2px solid var(--surface);
        background: var(--text);
        color: var(--text-inverse);
        font: var(--jx-weight-bold) var(--jx-text-xs) / 1 var(--jx-font-mono);
        white-space: nowrap;
        box-shadow: var(--shadow-sm);
      }
      .jx-tpin--corrida { background: var(--brand); color: var(--brand-contrast); }
      .jx-tpin--destino { background: var(--success); color: var(--on-color); }
      .jx-tpin--zona { background: var(--surface); color: var(--text); border-color: var(--text); }
      .jx-tpin--zona-sel { background: var(--brand); color: var(--brand-contrast); border-color: var(--surface); }
      .jx-tpin--alerta { background: var(--surface); color: var(--error); border-color: var(--error); }
      .jx-tmap .leaflet-container { font-family: var(--jx-font-body); }
    `,
  ],
})
export class TorreMapComponent implements AfterViewInit, OnDestroy {
  readonly zonas = input<MapaZona[]>([]);
  readonly pessoas = input<MapaPessoa[]>([]);
  readonly destinos = input<MapaDestino[]>([]);
  readonly ariaLabel = input<string>('Mapa da área');
  /** Linha de corte em desenho (modo dividir): pontos [lat, lng]. */
  readonly linha = input<[number, number][]>([]);
  /** Clique numa zona. */
  readonly zonaClick = output<number>();
  /** Clique no mapa fora de uma zona: [lat, lng] (usado para desenhar a linha). */
  readonly mapaClick = output<[number, number]>();

  @ViewChild('el', { static: true }) private el!: ElementRef<HTMLDivElement>;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private map: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private zoneLayer: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private pinLayer: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private lineLayer: any = null;
  private fitted = false;
  private unwatchTheme: (() => void) | null = null;
  private ro: ResizeObserver | null = null;

  constructor() {
    effect(() => {
      this.zonas();
      this.pessoas();
      this.destinos();
      this.linha();
      this.render();
    });
  }

  async ngAfterViewInit(): Promise<void> {
    L = await loadLeaflet();
    this.map = L.map(this.el.nativeElement, {
      center: MAP_DEFAULT_CENTER,
      zoom: 14,
      zoomControl: true,
      attributionControl: true,
    });
    brandTileLayer(L).addTo(this.map);
    this.zoneLayer = L.layerGroup().addTo(this.map);
    this.lineLayer = L.layerGroup().addTo(this.map);
    this.pinLayer = L.layerGroup().addTo(this.map);
    this.map.on('click', (e: { latlng: { lat: number; lng: number } }) =>
      this.mapaClick.emit([e.latlng.lat, e.latlng.lng])
    );
    this.unwatchTheme = onThemeChange(() => this.render());
    this.ro = new ResizeObserver(() => this.map?.invalidateSize());
    this.ro.observe(this.el.nativeElement);
    this.render();
  }

  ngOnDestroy(): void {
    this.unwatchTheme?.();
    this.ro?.disconnect();
    this.map?.remove();
    this.map = null;
  }

  /** Recentraliza nas zonas (usado ao trocar de modo). */
  refit(): void {
    this.fitted = false;
    this.render();
  }

  private render(): void {
    if (!this.map || !L) return;
    const palette = readMapPalette(this.el.nativeElement);
    const css = getComputedStyle(this.el.nativeElement);
    const errorColor = css.getPropertyValue('--error').trim() || palette.zone;
    const brandColor = css.getPropertyValue('--brand').trim() || palette.zone;

    this.zoneLayer.clearLayers();
    this.pinLayer.clearLayers();
    this.lineLayer.clearLayers();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bounds: any[] = [];

    this.zonas().forEach((z, i) => {
      const ring = z.boundary?.coordinates?.[0];
      if (!ring?.length) return;
      const latlngs = ring.map(([lng, lat]) => [lat, lng]);
      const color = z.alerta ? errorColor : z.selecionada ? brandColor : zoneColor(i, this.el.nativeElement);
      const style = z.selecionada
        ? { color, weight: 3, opacity: 1, fillColor: color, fillOpacity: 0.2 }
        : z.alerta
          ? { ...referenceZoneStyle(color), fillOpacity: 0.1 }
          : { color, weight: 2, opacity: 0.9, fillColor: color, fillOpacity: 0.1 };
      const poly = L.polygon(latlngs, style).addTo(this.zoneLayer);
      poly.on('click', (ev: { originalEvent?: Event }) => {
        ev.originalEvent?.stopPropagation?.();
        L.DomEvent.stopPropagation(ev);
        this.zonaClick.emit(z.id);
      });
      bounds.push(...latlngs);
      if (z.rotulo) {
        const cls = z.alerta ? 'jx-tpin--alerta' : z.selecionada ? 'jx-tpin--zona-sel' : 'jx-tpin--zona';
        const marker = L.marker(poly.getBounds().getCenter(), {
          icon: this.pill(z.rotulo, cls),
          keyboard: false,
        }).addTo(this.pinLayer);
        marker.on('click', () => this.zonaClick.emit(z.id));
      }
    });

    for (const d of this.destinos()) {
      L.marker([d.lat, d.lng], { icon: this.pill(`#${d.id}`, 'jx-tpin--destino'), keyboard: false }).addTo(
        this.pinLayer
      );
      bounds.push([d.lat, d.lng]);
    }
    for (const p of this.pessoas()) {
      L.marker([p.lat, p.lng], {
        icon: this.pill(p.nome, p.emCorrida ? 'jx-tpin--corrida' : ''),
        keyboard: false,
        zIndexOffset: 500,
      }).addTo(this.pinLayer);
      bounds.push([p.lat, p.lng]);
    }

    const linha = this.linha();
    if (linha.length) {
      L.polyline(linha, { color: brandColor, weight: 3, dashArray: '8 6' }).addTo(this.lineLayer);
      for (const pt of linha) {
        L.circleMarker(pt, { radius: 5, color: brandColor, fillColor: brandColor, fillOpacity: 1 }).addTo(
          this.lineLayer
        );
      }
    }

    if (!this.fitted && bounds.length) {
      this.map.fitBounds(bounds, { padding: [32, 32], maxZoom: 15 });
      this.fitted = true;
    }
  }

  private pill(texto: string, cls: string) {
    const safe = texto.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    return L.divIcon({
      className: 'jx-tpin-host',
      html: `<span class="jx-tpin ${cls}">${safe}</span>`,
      iconSize: [0, 0],
    });
  }
}
