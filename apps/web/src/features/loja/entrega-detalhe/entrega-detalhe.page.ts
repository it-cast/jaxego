import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { Trail, TrailMapComponent } from '@jaxego/shared/components/trail-map/trail-map.component';
import { packageLabel as fmtPackage } from '@jaxego/shared/util/delivery-format';
import { TrackingState } from '@jaxego/shared/components/tracking-timeline/tracking-timeline.component';
import { DeliveryService } from '../entregas/delivery.service';
import { FavoritosService } from '../favoritos/favoritos.service';
import { BalcaoMapComponent, type BalcaoPin } from '../balcao/balcao-map.component';
import { ESTADO_CURTO, estadoDot, type DeliveryDetailV4 } from '../entregas/delivery-v4.models';
import { FaIconComponent } from '@fortawesome/angular-fontawesome';
import { faStar, faBan, faCopy, faCheck } from '@fortawesome/free-solid-svg-icons';

interface ProvaResumo {
  foto: boolean;
  gps_distancia_m: number | null;
}

interface Linha {
  created_at: string | null;
  accepted_at: string | null;
  accept_seconds: number | null;
  collected_at: string | null;
  delivered_at: string | null;
  finalized_at: string | null;
  cancelled_at: string | null;
  coleta: ProvaResumo | null;
  entrega: ProvaResumo | null;
}

interface Recado {
  id: number;
  author: string;
  text: string;
  sent_at: string;
}

/** Recados prontos da loja ao entregador (wireframe Loja-Entrega · Conversa). */
const RECADOS_RAPIDOS = [
  'Cliente pediu troco para R$ 100',
  'Deixar na portaria',
  'Ligar ao chegar',
] as const;

/**
 * Entrega em detalhe (layout v4): "a linha" de estados no topo, mapa com a
 * previsão de chegada, e à direita entregador, conversa, comprovação e valores.
 * Campos que o backend de entregas ainda pode não mandar (código, ETA, posição)
 * aparecem só quando existem.
 */
@Component({
  selector: 'jx-entrega-detalhe-page',
  standalone: true,
  imports: [FormsModule, RouterLink, BalcaoMapComponent, TrailMapComponent, FaIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './entrega-detalhe.page.html',
  styleUrl: './entrega-detalhe.page.scss',
})
export class EntregaDetalhePage implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly service = inject(DeliveryService);
  private readonly favService = inject(FavoritosService);
  private readonly http = inject(HttpClient);

  protected readonly iconStar = faStar;
  protected readonly iconBan = faBan;
  protected readonly iconCopy = faCopy;
  protected readonly iconCheck = faCheck;
  protected readonly pixCopied = signal(false);

  protected readonly delivery = signal<DeliveryDetailV4 | null>(null);
  protected readonly trail = signal<Trail | null>(null);
  protected readonly linha = signal<Linha | null>(null);
  protected readonly recados = signal<Recado[]>([]);
  protected readonly rapidos = RECADOS_RAPIDOS;
  protected readonly linkCopiado = signal(false);
  protected readonly enviando = signal(false);
  protected readonly erroRecado = signal<string | null>(null);
  protected recadoTexto = '';
  protected readonly estadoCurto = ESTADO_CURTO;
  protected readonly estadoDot = estadoDot;
  protected readonly notFound = signal(false);
  protected readonly selectedStars = signal(0);
  protected readonly rated = signal(false);
  protected readonly justRated = signal(false);
  protected readonly ratingSubmitting = signal(false);
  protected readonly isFavorited = signal(false);
  protected readonly favProcessing = signal(false);
  protected readonly isBlocked = signal(false);
  protected readonly blockProcessing = signal(false);
  protected ratingComment = '';

  private deliveryId = 0;
  private pollHandle: ReturnType<typeof setInterval> | null = null;
  private trailHandle: ReturnType<typeof setInterval> | null = null;

  async ngOnInit(): Promise<void> {
    this.deliveryId = Number(this.route.snapshot.paramMap.get('id') ?? 0);
    await this.load();
    // F4.1: while CRIADA (no courier yet), poll until a courier accepts.
    this.pollHandle = setInterval(() => void this.poll(), 5000);
    // Trajeto: com entrega em andamento, relê a cada 1 min (mesmo ritmo do envio do app)
    void this.loadTrail();
    this.trailHandle = setInterval(() => {
      const d = this.delivery();
      if (d && this.ativa(d)) void this.load().then(() => this.loadTrail());
    }, 60_000);
  }

  protected ativa(d: DeliveryDetailV4): boolean {
    return d.state === 'ACEITA' || d.state === 'COLETADA';
  }

  private async loadTrail(): Promise<void> {
    const d = this.delivery();
    if (!d || !d.courier_id) return;
    this.trail.set(await this.service.getTrail(d.id));
  }

  ngOnDestroy(): void {
    if (this.pollHandle) clearInterval(this.pollHandle);
    if (this.trailHandle) clearInterval(this.trailHandle);
  }

  private async load(): Promise<void> {
    const d = await this.service.get(this.deliveryId);
    if (d === null) {
      this.notFound.set(true);
      return;
    }
    this.delivery.set(d);
    void this.loadLinha(d);
    if (d.state === 'FINALIZADA') {
      const existing = await this.service.getRating(d.id);
      if (existing) {
        this.selectedStars.set(existing.stars);
        this.ratingComment = existing.comment ?? '';
        this.rated.set(true);
      }
      if (d.courier_id) {
        const [favs, blocks] = await Promise.all([
          this.favService.listFavorites(),
          this.favService.listBlocks(),
        ]);
        this.isFavorited.set(favs.some(f => f.courier_id === d.courier_id));
        this.isBlocked.set(blocks.some(b => b.courier_id === d.courier_id));
      }
    }
  }

  private async loadLinha(d: DeliveryDetailV4): Promise<void> {
    try {
      this.linha.set(
        await firstValueFrom(this.http.get<Linha>(`/v1/merchants/me/deliveries/${d.id}/linha`)),
      );
    } catch {
      this.linha.set(null);
    }
    if (d.courier_id) await this.loadRecados(d.id);
  }

  private async loadRecados(id: number): Promise<void> {
    try {
      this.recados.set(
        await firstValueFrom(this.http.get<Recado[]>(`/v1/merchants/me/deliveries/${id}/conversa`)),
      );
    } catch {
      /* conversa indisponível: a tela segue sem ela */
    }
  }

  /** Conversa só existe com entregador a caminho (o backend recusa fora disso). */
  protected podeConversar(d: DeliveryDetailV4): boolean {
    return this.ativa(d);
  }

  protected async enviarRecado(d: DeliveryDetailV4, texto: string): Promise<void> {
    const text = texto.trim();
    if (!text || this.enviando()) return;
    this.enviando.set(true);
    this.erroRecado.set(null);
    try {
      const n = await firstValueFrom(
        this.http.post<Recado>(`/v1/merchants/me/deliveries/${d.id}/conversa`, { text }),
      );
      this.recados.update((l) => [...l, n]);
      this.recadoTexto = '';
    } catch {
      this.erroRecado.set('Não deu para enviar o recado. Tente de novo.');
    }
    this.enviando.set(false);
  }

  protected async copiarLink(d: DeliveryDetailV4): Promise<void> {
    try {
      await navigator.clipboard.writeText(`${location.origin}/r/${d.public_token}`);
      this.linkCopiado.set(true);
      setTimeout(() => this.linkCopiado.set(false), 2500);
    } catch {
      /* área de transferência bloqueada: sem ação */
    }
  }

  protected hora(iso: string | null | undefined): string {
    if (!iso) return '';
    return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }

  /** Hora prevista de chegada ("20:24") a partir dos minutos que faltam. */
  protected chegada(d: DeliveryDetailV4): string | null {
    if (d.eta_minutes == null) return null;
    return this.hora(new Date(Date.now() + d.eta_minutes * 60_000).toISOString());
  }

  protected readonly pins = computed<BalcaoPin[]>(() => {
    const d = this.delivery();
    if (!d) return [];
    const out: BalcaoPin[] = [];
    if (typeof d.dropoff_lat === 'number' && typeof d.dropoff_lng === 'number') {
      out.push({ lat: d.dropoff_lat, lng: d.dropoff_lng, label: 'B  Cliente', kind: 'destination' });
    }
    const p = d.courier_position;
    if (p) out.push({ lat: p.lat, lng: p.lng, label: d.courier_name ?? 'Entregador', kind: 'courier' });
    return out;
  });

  /** Segundos desde a última posição do entregador, para "atualizada há 8 s". */
  protected posicaoHa(d: DeliveryDetailV4): string | null {
    const u = d.courier_position?.updated_at;
    if (!u) return null;
    const s = Math.max(0, Math.round((Date.now() - new Date(u).getTime()) / 1000));
    return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
  }

  /** Estações de "a linha": feito, agora e falta, cada uma com o horário que existe. */
  protected estacoes(d: DeliveryDetailV4): { rotulo: string; detalhe: string; estado: 'feito' | 'agora' | 'falta' }[] {
    const l = this.linha();
    const st = this.trackingState(d);
    const ordem = ['CRIADA', 'ACEITA', 'COLETADA', 'ENTREGUE', 'FINALIZADA'];
    const i = ordem.indexOf(st);
    const marca = (n: number): 'feito' | 'agora' | 'falta' => (n < i ? 'feito' : n === i ? 'agora' : 'falta');
    const eta = d.eta_minutes != null ? `chega em ${d.eta_minutes} min` : '';
    const nome = (d.courier_name ?? '').split(' ')[0];
    return [
      { rotulo: 'Criada', detalhe: this.hora(l?.created_at ?? d.created_at), estado: marca(0) },
      {
        rotulo: nome ? `Aceita por ${nome}` : 'Aceita',
        detalhe: l?.accepted_at
          ? `${this.hora(l.accepted_at)}${l.accept_seconds != null ? ', em ' + l.accept_seconds + ' s' : ''}`
          : '',
        estado: marca(1),
      },
      {
        rotulo: 'Coletada',
        detalhe: l?.collected_at ? `${this.hora(l.collected_at)}${l.coleta?.foto ? ', foto ok' : ''}` : '',
        estado: marca(2),
      },
      {
        rotulo: st === 'COLETADA' ? 'A caminho' : 'Entregue',
        detalhe: st === 'COLETADA' ? eta : l?.delivered_at ? this.hora(l.delivered_at) : 'foto ou código',
        estado: st === 'COLETADA' ? 'agora' : marca(3),
      },
      {
        rotulo: 'Finalizada',
        detalhe: l?.finalized_at ? this.hora(l.finalized_at) : 'valores conferidos',
        estado: marca(4),
      },
    ];
  }

  private async poll(): Promise<void> {
    const state = this.delivery()?.state;
    const pollStates = ['CRIADA', 'AGENDADA', 'SEM_RESPOSTA', 'AGUARDANDO_PAGAMENTO'];
    if (!pollStates.includes(state ?? '')) {
      if (this.pollHandle) clearInterval(this.pollHandle);
      this.pollHandle = null;
      return;
    }
    await this.load();
  }

  protected async copyPix(code: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(code);
      this.pixCopied.set(true);
      setTimeout(() => this.pixCopied.set(false), 2500);
    } catch { /* clipboard bloqueado — sem ação */ }
  }

  protected trackingState(d: DeliveryDetailV4): TrackingState {
    // SEM_RESPOSTA e AGENDADA aparecem como CRIADA para a loja — o estado interno é
    // usado apenas pelo app do entregador e pelo dispatch.
    if (d.state === 'AGENDADA' || d.state === 'SEM_RESPOSTA') return 'CRIADA';
    return d.state as TrackingState;
  }

  protected readonly packageLabel = fmtPackage;

  /** Coords do destino para o mapa, ou null (lint/type-safe). */
  protected coords(d: DeliveryDetailV4): { lat: number; lng: number } | null {
    return typeof d.dropoff_lat === 'number' && typeof d.dropoff_lng === 'number'
      ? { lat: d.dropoff_lat, lng: d.dropoff_lng }
      : null;
  }

  /** Só pré-aceite (CORRECAO-249/250) — o backend rejeita CANCELADA a partir
   * de ACEITA/COLETADA, então o botão nem aparece depois que um entregador aceita. */
  protected canCancel(d: DeliveryDetailV4): boolean {
    return ['AGENDADA', 'CRIADA', 'SEM_RESPOSTA'].includes(d.state);
  }

  protected cancelLabel(_d: DeliveryDetailV4): string {
    return 'Cancelar (sem custo)';
  }

  protected fmtScheduled(iso: string | null | undefined): string {
    if (!iso) return '';
    return new Date(iso).toLocaleString('pt-BR', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
  }

  protected async submitRating(d: DeliveryDetailV4): Promise<void> {
    if (this.selectedStars() === 0 || this.ratingSubmitting()) return;
    this.ratingSubmitting.set(true);
    const ok = await this.service.rate(d.id, this.selectedStars(), this.ratingComment.trim() || null);
    this.ratingSubmitting.set(false);
    if (ok) {
      this.rated.set(true);
      this.justRated.set(true);
    }
  }

  protected async toggleFavorite(courierId: number): Promise<void> {
    this.favProcessing.set(true);
    try {
      if (this.isFavorited()) {
        await this.favService.removeFavorite(courierId);
        this.isFavorited.set(false);
      } else {
        await this.favService.addFavorite(courierId);
        this.isFavorited.set(true);
      }
    } catch { /* already exists or not found — ignore */ }
    this.favProcessing.set(false);
  }

  protected async toggleBlock(courierId: number): Promise<void> {
    this.blockProcessing.set(true);
    try {
      if (this.isBlocked()) {
        await this.favService.removeBlock(courierId);
        this.isBlocked.set(false);
      } else {
        await this.favService.addBlock(courierId);
        this.isBlocked.set(true);
        this.isFavorited.set(false);
      }
    } catch { /* already exists or not found */ }
    this.blockProcessing.set(false);
  }

  protected async cancel(d: DeliveryDetailV4): Promise<void> {
    const ok = await this.service.cancel(d.id);
    if (ok) {
      this.delivery.set({ ...d, state: 'CANCELADA' });
    }
  }

  protected fmtPhone(e164: string | null | undefined): string {
    if (!e164) return '—';
    // +5522988882922 → (22) 98888-2922
    const digits = e164.replace(/^\+55/, '');
    if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
    if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
    return e164;
  }

  protected fmtCents(cents: number | null | undefined): string {
    if (cents == null) return '—';
    return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  protected fmtDate(iso: string | null | undefined): string {
    if (!iso) return '—';
    return new Date(iso).toLocaleDateString('pt-BR', {
      day: '2-digit', month: '2-digit', year: 'numeric',
    });
  }

  protected vehicleLabel(type: string | null | undefined): string {
    const LABELS: Record<string, string> = {
      moto: 'Moto',
      bicicleta: 'Bicicleta',
      carro: 'Carro',
      a_pe: 'A pé',
    };
    return (type && LABELS[type]) ?? type ?? '—';
  }
}
