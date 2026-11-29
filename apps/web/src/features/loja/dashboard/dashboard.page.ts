import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { WarnBannerComponent } from '@jaxego/shared/state';
import { formatCents } from '@jaxego/shared/util/money';
import { AvisosEntregaService } from '../avisos/avisos-entrega.service';
import { BalcaoMapComponent, type BalcaoPin } from '../balcao/balcao-map.component';
import { ChamarLinhaComponent } from '../balcao/chamar-linha.component';
import {
  LojaInsightsService,
  type FinanceiroResumo,
  type Turno,
  type TurnoItem,
} from '../balcao/loja-insights.service';
import { PontoViradaComponent } from '../balcao/ponto-virada.component';
import { ReguaTurnoComponent } from '../balcao/regua-turno.component';
import { DeliveryService } from '../entregas/delivery.service';
import {
  EM_ANDAMENTO,
  ESTADO_CURTO,
  estadoDot,
  type DeliveryDetailV4,
} from '../entregas/delivery-v4.models';

interface Comanda {
  item: TurnoItem;
  detail: DeliveryDetailV4 | null;
}

const POLL_MS = 20_000;

/**
 * Loja · Balcão (layout v4, substitui o painel da tela 11). De cima para baixo:
 * chamar em uma linha, a régua do turno, o mapa com o que está andando e a fila de
 * comandas ao lado, com o ponto de virada do plano no fim da fila. Atualiza com os
 * avisos de entrega (aceite/coleta/entrega) e a cada 20 s. Tokens apenas.
 */
@Component({
  selector: 'jx-loja-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    WarnBannerComponent,
    ChamarLinhaComponent,
    ReguaTurnoComponent,
    BalcaoMapComponent,
    PontoViradaComponent,
  ],
  templateUrl: './dashboard.page.html',
  styleUrl: './dashboard.page.scss',
})
export class LojaDashboardPage implements OnInit {
  private readonly insights = inject(LojaInsightsService);
  private readonly deliveries = inject(DeliveryService);

  protected readonly turno = signal<Turno | null>(null);
  protected readonly resumo = signal<FinanceiroResumo | null>(null);
  protected readonly comandas = signal<Comanda[]>([]);
  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  /** Invoice banner hook (RN-025) — mantido escondido como antes. */
  protected readonly showInvoiceBanner = signal(false);

  protected readonly estadoCurto = ESTADO_CURTO;
  protected readonly dot = estadoDot;

  protected readonly aCaminho = computed(
    () => this.comandas().filter((c) => c.item.state === 'COLETADA').length,
  );

  protected readonly temPosicaoAoVivo = computed(() =>
    this.comandas().some((c) => !!c.detail?.courier_position),
  );

  protected readonly pins = computed<BalcaoPin[]>(() => {
    const t = this.turno();
    const out: BalcaoPin[] = [];
    if (t?.store_lat != null && t.store_lng != null) {
      out.push({ lat: t.store_lat, lng: t.store_lng, label: 'Loja', kind: 'store' });
    }
    for (const c of this.comandas()) {
      const d = c.detail;
      if (!d) continue;
      const pos = d.courier_position;
      if (pos && (c.item.state === 'ACEITA' || c.item.state === 'COLETADA')) {
        out.push({
          lat: pos.lat,
          lng: pos.lng,
          label: c.item.courier_name ?? 'Entregador',
          kind: 'courier',
        });
      }
      if (d.dropoff_lat != null && d.dropoff_lng != null) {
        out.push({ lat: d.dropoff_lat, lng: d.dropoff_lng, label: `#${d.id}`, kind: 'destination' });
      }
    }
    return out;
  });

  /** O frete médio mais baixo do mês, para o "a partir de" da linha de chamada. */
  protected readonly aPartirDe = computed(() => {
    const lista = this.resumo()?.frete_por_bairro ?? [];
    if (!lista.length) return null;
    return formatCents(Math.min(...lista.map((f) => f.avg_price_cents)));
  });

  constructor() {
    const avisos = inject(AvisosEntregaService);
    let vista = avisos.versao();
    effect(() => {
      const v = avisos.versao();
      if (v === vista) return;
      vista = v;
      untracked(() => void this.load());
    });
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void this.load();
    }, POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  ngOnInit(): void {
    void this.load();
    this.insights.resumo().then(
      (r) => this.resumo.set(r),
      () => this.resumo.set(null),
    );
  }

  protected async load(): Promise<void> {
    try {
      const t = await this.insights.turno();
      this.turno.set(t);
      const andando = t.items.filter((i) => EM_ANDAMENTO.has(i.state)).slice(-8).reverse();
      const anteriores = new Map(this.comandas().map((c) => [c.item.id, c.detail]));
      const detalhes = await Promise.all(
        andando.map((i) => this.deliveries.get(i.id) as Promise<DeliveryDetailV4 | null>),
      );
      this.comandas.set(
        andando.map((item, k) => ({ item, detail: detalhes[k] ?? anteriores.get(item.id) ?? null })),
      );
      this.state.set('ready');
    } catch {
      if (!this.turno()) this.state.set('error');
    }
  }

  protected endereco(c: Comanda): string {
    const d = c.detail;
    if (!d?.dropoff_address) return c.item.neighborhood_name ?? '';
    const num = d.dropoff_number ? `, ${d.dropoff_number}` : '';
    const bairro = d.dropoff_neighborhood_name ?? c.item.neighborhood_name;
    return `${d.dropoff_address}${num}${bairro ? ', ' + bairro : ''}`;
  }

  /** Tempo à direita da comanda: previsão de chegada, ou há quanto tempo procura. */
  protected tempo(c: Comanda): string {
    const eta = c.detail?.eta_minutes;
    if (eta != null && (c.item.state === 'COLETADA' || c.item.state === 'ACEITA')) return `${eta} min`;
    if ((c.item.state === 'CRIADA' || c.item.state === 'SEM_RESPOSTA') && c.item.created_at) {
      const s = Math.max(0, Math.floor((Date.now() - new Date(c.item.created_at).getTime()) / 1000));
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }
    return '';
  }

  protected rodape(c: Comanda): string {
    if (c.item.courier_name) {
      const v = c.detail?.courier_vehicle_type;
      return v ? `${c.item.courier_name}, ${v}` : c.item.courier_name;
    }
    return c.item.state === 'SEM_RESPOSTA' ? 'ninguém aceitou ainda' : 'ofertas em andamento';
  }

  protected preco(c: Comanda): string {
    return c.item.price_cents != null ? formatCents(c.item.price_cents) : '';
  }
}
