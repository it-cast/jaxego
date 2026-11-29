import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { ErrorStateComponent } from '@jaxego/shared/state';
import {
  LiveMapComponent,
  LiveMapPoint,
} from '@jaxego/shared/components/live-map/live-map.component';
import {
  TrackingState,
  TrackingTimelineComponent,
} from '@jaxego/shared/components/tracking-timeline/tracking-timeline.component';
import {
  PublicTracking,
  PublicTrackingService,
  RecipientNoteKind,
} from './public-tracking.service';

const TERMINAL = ['FINALIZADA', 'CANCELADA', 'RECUSADA_NO_DESTINO'];
const MOVING = ['ACEITA', 'COLETADA'];
/** Com a corrida andando o mapa atualiza a cada 15 s; parado, a cada minuto. */
const POLL_MOVING_MS = 15_000;
const POLL_IDLE_MS = 60_000;

const VEHICLE: Record<string, string> = {
  moto: 'Moto',
  bicicleta: 'Bicicleta',
  carro: 'Carro',
  a_pe: 'A pé',
  ape: 'A pé',
};

const NOTE_LABEL: Record<RecipientNoteKind, string> = {
  vou_descer: 'Vou descer',
  deixar_portaria: 'Deixar na portaria',
};

/**
 * Rastreio público (tela 26) no layout v4 — SEM login, uma tela só: previsão, mapa,
 * código e dois avisos rápidos (Padroes.html, "Público").
 *
 * - Cabeçalho escuro com a loja, o título por estado e a previsão em minutos (mono).
 * - Mapa (lazy, nunca bloqueia o LCP) com loja, entregador e destino.
 * - Código da entrega (só em COLETADA) — o cliente diz ao entregador na porta.
 * - A linha de etapas (jx-tracking-timeline) + o veículo, para reconhecer na porta.
 * - "Avise o entregador": vou descer / deixar na portaria.
 * - Sem sinal: mantém a última atualização e avisa; um 404 vira o estado genérico
 *   de link inválido (anti-enumeração).
 * Atualiza a cada 15 s com a corrida andando e pausa com a aba escondida.
 */
@Component({
  selector: 'jx-public-tracking-page',
  standalone: true,
  imports: [TrackingTimelineComponent, LiveMapComponent, ErrorStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="jx-track">
      @if (notFound()) {
        <header class="jx-track__head">
          <span class="jx-track__brand">Jaxegô</span>
        </header>
        <section class="jx-track__body">
          <div class="jx-track__card">
            <jx-error-state
              message="Link de rastreio expirado ou entrega não encontrada. Confira com a loja."
            />
          </div>
        </section>
      } @else {
        @if (data(); as d) {
          <header class="jx-track__head">
            <span class="jx-track__store">
              {{ d.merchant_name ? d.merchant_name + ', seu pedido' : 'Seu pedido' }}
            </span>
            <h1 class="jx-track__title">
              @if (d.state === 'COLETADA') {
                Seu pedido chega <em class="jx-track__accent">rapidinho</em>
              } @else {
                {{ headline(d.state) }}
              }
            </h1>
            @if (etaMinutes(); as eta) {
              <p class="jx-track__eta">
                <span class="jx-track__eta-num">{{ eta }} min</span>
                <span class="jx-track__eta-at">previsão {{ etaClock(eta) }}</span>
              </p>
            } @else if (sub(d.state)) {
              <p class="jx-track__sub">{{ sub(d.state) }}</p>
            }
          </header>

          @if (offline()) {
            <div class="jx-track__offline" role="status" aria-live="polite">
              <strong>Você está sem internet.</strong>
              Mostramos a última atualização{{ lastUpdate() ? ', das ' + lastUpdate() : '' }}.
              A página tenta de novo sozinha.
            </div>
          }

          @if (d.courier_position; as pos) {
            <section class="jx-track__map" aria-label="Mapa da entrega">
              <jx-live-map
                [lat]="pos.lat"
                [lng]="pos.lng"
                [points]="mapPoints()"
                kind="courier"
                label="ao vivo"
                [live]="!offline()"
                ariaLabel="Posição aproximada do entregador, da loja e do destino"
              />
              <p class="jx-track__legend">
                <span class="jx-track__dot jx-track__dot--courier" aria-hidden="true"></span>entregador
                @if (d.store_position) {
                  <span class="jx-track__dot jx-track__dot--store" aria-hidden="true"></span>loja
                }
                @if (d.destination_position) {
                  <span class="jx-track__dot jx-track__dot--dest" aria-hidden="true"></span>você
                }
              </p>
            </section>
          }

          <section class="jx-track__body">
            @if (d.confirmation_code) {
              <div class="jx-track__code" aria-labelledby="jx-code-title">
                <span id="jx-code-title" class="jx-track__code-title">Código da entrega</span>
                <div class="jx-track__code-row">
                  <span class="jx-track__code-num" [attr.aria-label]="spelled(d.confirmation_code)">{{
                    d.confirmation_code
                  }}</span>
                  <span class="jx-track__hint">
                    Diga ao entregador quando receber. Não passe por telefone.
                  </span>
                </div>
              </div>
            }

            <div class="jx-track__card">
              <jx-tracking-timeline [state]="trackingState(d)" [entries]="d.timeline" />
              @if (vehicle(d); as v) {
                <p class="jx-track__vehicle">{{ v }}</p>
              }
            </div>

            @if (d.can_send_note) {
              <div class="jx-track__notes" role="group" aria-labelledby="jx-note-title">
                <span id="jx-note-title" class="jx-track__label">Avise o entregador</span>
                <div class="jx-track__note-row">
                  @for (k of noteKinds; track k) {
                    <button
                      type="button"
                      class="jx-track__btn"
                      [class.jx-track__btn--on]="d.note === k"
                      [attr.aria-pressed]="d.note === k"
                      [disabled]="sending() || offline()"
                      (click)="sendNote(k)"
                    >
                      {{ noteLabel[k] }}
                    </button>
                  }
                </div>
                @if (noteMsg(); as m) {
                  <p class="jx-track__hint" role="status" aria-live="polite">{{ m }}</p>
                }
              </div>
            }

            @if (paymentLine(d); as p) {
              <p class="jx-track__pay">
                Você paga <strong class="jx-track__money">{{ p }}</strong> ao entregador, em
                dinheiro ou na maquininha da loja.
              </p>
            }

            <p class="jx-track__foot">
              Entrega feita pelo Jaxegô. Mostramos só o necessário para você receber.
            </p>
          </section>
        } @else {
          <header class="jx-track__head" aria-busy="true">
            <span class="jx-track__store">Seu pedido</span>
            <span class="jx-track__sk jx-track__sk--title"></span>
            <span class="jx-track__sk"></span>
          </header>
          <section class="jx-track__body">
            <div class="jx-track__card" aria-busy="true">
              <p class="jx-track__hint" role="status" aria-live="polite">
                {{ offline() ? 'Você está sem internet. Tentamos de novo sozinhos.' : 'Carregando o acompanhamento…' }}
              </p>
              <span class="jx-track__sk"></span>
              <span class="jx-track__sk"></span>
              <span class="jx-track__sk"></span>
            </div>
          </section>
        }
      }
    </main>
  `,
  styleUrl: './public-tracking.page.scss',
})
export class PublicTrackingPage implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly service = inject(PublicTrackingService);

  protected readonly data = signal<PublicTracking | null>(null);
  protected readonly notFound = signal(false);
  protected readonly offline = signal(false);
  protected readonly lastUpdate = signal<string | null>(null);
  protected readonly sending = signal(false);
  protected readonly noteMsg = signal<string | null>(null);

  protected readonly noteKinds: RecipientNoteKind[] = ['vou_descer', 'deixar_portaria'];
  protected readonly noteLabel = NOTE_LABEL;

  protected readonly etaMinutes = computed(() => {
    const d = this.data();
    if (!d || !MOVING.includes(d.state)) return null;
    if (d.eta_minutes != null) return d.eta_minutes;
    return d.eta_seconds != null ? Math.max(1, Math.ceil(d.eta_seconds / 60)) : null;
  });

  protected readonly mapPoints = computed<LiveMapPoint[]>(() => {
    const d = this.data();
    const pts: LiveMapPoint[] = [];
    if (d?.store_position) pts.push({ ...d.store_position, kind: 'store', title: 'Loja' });
    if (d?.destination_position) {
      pts.push({ ...d.destination_position, kind: 'destination', title: 'Você' });
    }
    return pts;
  });

  private token = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private readonly onVisibility = () => {
    if (!document.hidden && !this.isTerminal()) void this.load();
  };

  ngOnInit(): void {
    this.token = this.route.snapshot.paramMap.get('token') ?? '';
    document.addEventListener('visibilitychange', this.onVisibility);
    void this.load();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.clearTimer();
  }

  protected trackingState(d: PublicTracking): TrackingState {
    if (d.state === 'AGENDADA' || d.state === 'AGUARDANDO_PAGAMENTO') return 'CRIADA';
    return d.state as TrackingState;
  }

  protected headline(state: string): string {
    switch (state) {
      case 'ACEITA':
        return 'O entregador vai buscar seu pedido';
      case 'ENTREGUE':
      case 'FINALIZADA':
        return 'Pedido entregue';
      case 'CANCELADA':
        return 'Entrega cancelada';
      case 'RECUSADA_NO_DESTINO':
        return 'Não foi possível entregar';
      case 'SEM_RESPOSTA':
        return 'Ainda procurando um entregador';
      default:
        return 'Procurando um entregador';
    }
  }

  protected sub(state: string): string | null {
    switch (state) {
      case 'ENTREGUE':
      case 'FINALIZADA':
        return 'Obrigado por receber pelo Jaxegô.';
      case 'CANCELADA':
        return 'Fale com a loja para saber o que houve.';
      case 'RECUSADA_NO_DESTINO':
        return 'O pedido volta para a loja. Fale com ela para combinar.';
      case 'ACEITA':
      case 'COLETADA':
        return null;
      default:
        return 'Avisamos aqui assim que alguém aceitar.';
    }
  }

  protected etaClock(minutes: number): string {
    const at = new Date(Date.now() + minutes * 60_000);
    return at.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }

  /** Leitor de tela lê dígito a dígito ("4, 7, 2, 1"), não "quatro mil…". */
  protected spelled(code: string): string {
    return 'Código ' + code.split('').join(', ');
  }

  protected vehicle(d: PublicTracking): string | null {
    const c = d.courier;
    if (!c || !MOVING.concat('ENTREGUE').includes(d.state)) return null;
    const tipo = VEHICLE[c.vehicle_type] ?? c.vehicle_type;
    const desc = [tipo, c.vehicle_color, c.vehicle_model].filter(Boolean).join(' ');
    return c.vehicle_plate ? `${desc}, placa ${this.plate(c.vehicle_plate)}` : desc;
  }

  protected paymentLine(d: PublicTracking): string | null {
    const cents = d.payment?.amount_cents;
    if (!cents || TERMINAL.includes(d.state) || d.state === 'ENTREGUE') return null;
    return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  protected async sendNote(kind: RecipientNoteKind): Promise<void> {
    this.sending.set(true);
    this.noteMsg.set(null);
    const ok = await this.service.sendNote(this.token, kind);
    this.sending.set(false);
    if (ok) {
      const d = this.data();
      if (d) this.data.set({ ...d, note: kind });
      this.noteMsg.set(`Avisamos o entregador: “${NOTE_LABEL[kind]}”.`);
    } else {
      this.noteMsg.set('Não deu para avisar agora. Tente de novo em instantes.');
    }
  }

  private plate(p: string): string {
    const clean = p.replace(/\s|-/g, '').toUpperCase();
    return clean.length === 7 ? `${clean.slice(0, 3)} ${clean.slice(3)}` : clean;
  }

  private isTerminal(): boolean {
    const d = this.data();
    return !!d && TERMINAL.includes(d.state);
  }

  private async load(): Promise<void> {
    this.clearTimer();
    const result = await this.service.get(this.token);
    if (this.destroyed) return;
    if (!result.ok) {
      if (result.notFound) {
        this.notFound.set(true);
        return; // link inválido: não insiste
      }
      // Sem sinal (ou servidor fora): mantém o que já tem e tenta de novo.
      this.offline.set(true);
      this.schedule(POLL_MOVING_MS);
      return;
    }
    this.offline.set(false);
    this.data.set(result.data);
    this.lastUpdate.set(
      new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    );
    if (TERMINAL.includes(result.data.state)) return; // entrega acabou: para de consultar
    this.schedule(MOVING.includes(result.data.state) ? POLL_MOVING_MS : POLL_IDLE_MS);
  }

  private schedule(ms: number): void {
    this.clearTimer();
    if (this.destroyed || document.hidden) return; // volta no visibilitychange
    this.timer = setTimeout(() => void this.load(), ms);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
