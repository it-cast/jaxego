import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { TurnoItem } from './loja-insights.service';

interface Barra {
  id: number;
  label: string;
  title: string;
  left: number;
  width: number;
  lane: number;
  kind: 'agendada' | 'procurando' | 'aceita' | 'coletada' | 'entregue' | 'cancelada';
}

interface Marca {
  label: string;
  left: number;
}

const HORA = 3_600_000;
const KIND_LABEL: Record<Barra['kind'], string> = {
  agendada: 'agendada',
  procurando: 'procurando entregador',
  aceita: 'aceita',
  coletada: 'coletada, a caminho',
  entregue: 'entregue',
  cancelada: 'cancelada',
};

function kindOf(state: string): Barra['kind'] {
  switch (state) {
    case 'AGENDADA':
      return 'agendada';
    case 'ACEITA':
      return 'aceita';
    case 'COLETADA':
      return 'coletada';
    case 'ENTREGUE':
    case 'FINALIZADA':
      return 'entregue';
    case 'CANCELADA':
    case 'RECUSADA_NO_DESTINO':
    case 'SEM_RESPOSTA':
      return 'cancelada';
    default:
      return 'procurando';
  }
}

function hhmm(ms: number): string {
  return new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Régua do turno (layout v4, Loja · Balcão). Cada entrega do dia é uma barra do
 * horário em que foi criada (ou agendada) até a entrega; a cor é o estado. A linha
 * tangerina marca agora. Cada barra é um link para o detalhe. Tokens apenas.
 */
@Component({
  selector: 'jx-regua-turno',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <section class="jx-regua" aria-labelledby="jx-regua-titulo">
      <div class="jx-regua__head">
        <h2 id="jx-regua-titulo" class="jx-regua__title">Régua do turno</h2>
        <span class="jx-regua__sub">{{ subtitulo() }}</span>
        <span class="jx-regua__sp"></span>
        <ul class="jx-regua__legend" aria-label="Legenda">
          <li><span class="jx-regua__dot jx-regua__dot--agendada"></span>agendada</li>
          <li><span class="jx-regua__dot jx-regua__dot--aceita"></span>aceita</li>
          <li><span class="jx-regua__dot jx-regua__dot--coletada"></span>coletada</li>
          <li><span class="jx-regua__dot jx-regua__dot--entregue"></span>entregue</li>
        </ul>
      </div>

      @if (barras().length === 0) {
        <p class="jx-regua__empty">Nenhuma entrega hoje ainda. A primeira aparece aqui assim que você chamar.</p>
      } @else {
        <div
          class="jx-regua__track"
          [style.height.px]="altura()"
          role="list"
          aria-label="Entregas do dia na linha do tempo"
        >
          @for (m of marcas(); track m.label) {
            <span class="jx-regua__hour" [style.left.%]="m.left" aria-hidden="true">{{ m.label }}</span>
          }
          @for (b of barras(); track b.id) {
            <a
              role="listitem"
              class="jx-regua__bar jx-regua__bar--{{ b.kind }}"
              [routerLink]="['/loja/entregas', b.id]"
              [style.left.%]="b.left"
              [style.width.%]="b.width"
              [style.top.px]="28 + b.lane * 30"
              [attr.aria-label]="b.title"
              [attr.title]="b.title"
            >{{ b.label }}</a>
          }
          @if (agoraLeft() !== null) {
            <span class="jx-regua__now" [style.left.%]="agoraLeft()" aria-hidden="true"></span>
            <span class="jx-regua__now-label" [style.left.%]="agoraLeft()">agora {{ agoraLabel() }}</span>
          }
        </div>
      }
    </section>
  `,
  styleUrl: './regua-turno.component.scss',
})
export class ReguaTurnoComponent {
  readonly items = input<TurnoItem[]>([]);
  /** Instante de referência (ISO) — vem do servidor para não depender do relógio local. */
  readonly now = input<string | null>(null);

  private readonly agoraMs = computed(() => {
    const n = this.now();
    return n ? new Date(n).getTime() : Date.now();
  });

  /** Janela: de 2 h antes de agora (ou da 1ª entrega) até 1 h depois (ou do último agendamento). */
  private readonly janela = computed(() => {
    const agora = this.agoraMs();
    let ini = agora - 2 * HORA;
    let fim = agora + HORA;
    for (const it of this.items()) {
      const s = this.inicio(it);
      if (s !== null) ini = Math.min(ini, s);
      const e = this.fim(it, agora);
      if (e !== null) fim = Math.max(fim, e);
    }
    ini = Math.floor(ini / HORA) * HORA;
    fim = Math.ceil(fim / HORA) * HORA;
    if (fim - ini < 5 * HORA) fim = ini + 5 * HORA;
    if (fim - ini > 24 * HORA) ini = fim - 24 * HORA;
    return { ini, fim };
  });

  protected readonly marcas = computed<Marca[]>(() => {
    const { ini, fim } = this.janela();
    const total = fim - ini;
    const passo = total > 10 * HORA ? 2 * HORA : HORA;
    const out: Marca[] = [];
    for (let t = ini; t < fim; t += passo) {
      out.push({ label: `${new Date(t).getHours()}h`, left: ((t - ini) / total) * 100 });
    }
    return out;
  });

  protected readonly barras = computed<Barra[]>(() => {
    const { ini, fim } = this.janela();
    const total = fim - ini;
    const agora = this.agoraMs();
    const lanesFim: number[] = [];
    const out: Barra[] = [];
    const ordenados = [...this.items()]
      .map((it) => ({ it, s: this.inicio(it) }))
      .filter((x): x is { it: TurnoItem; s: number } => x.s !== null)
      .sort((a, b) => a.s - b.s);
    for (const { it, s } of ordenados) {
      const e = Math.max(this.fim(it, agora) ?? s + 20 * 60_000, s + 8 * 60_000);
      let lane = lanesFim.findIndex((f) => f <= s);
      if (lane === -1) {
        lane = lanesFim.length;
        lanesFim.push(e);
      } else {
        lanesFim[lane] = e;
      }
      const kind = kindOf(it.state);
      const nome = it.courier_name ? ` ${it.courier_name}` : '';
      const horario = it.state === 'AGENDADA' ? ` ${hhmm(s)}` : '';
      out.push({
        id: it.id,
        label: `#${it.id}${it.state === 'AGENDADA' ? horario : nome}`,
        title: `Entrega #${it.id}, ${KIND_LABEL[kind]}, ${hhmm(s)}${it.neighborhood_name ? ', ' + it.neighborhood_name : ''}`,
        left: Math.max(0, ((s - ini) / total) * 100),
        width: Math.max(2.5, Math.min(100, ((e - s) / total) * 100)),
        lane: Math.min(lane, 5),
        kind,
      });
    }
    return out;
  });

  protected readonly altura = computed(() => {
    const lanes = this.barras().reduce((m, b) => Math.max(m, b.lane + 1), 1);
    return 28 + lanes * 30 + 22;
  });

  protected readonly agoraLeft = computed(() => {
    const { ini, fim } = this.janela();
    const a = this.agoraMs();
    return a < ini || a > fim ? null : ((a - ini) / (fim - ini)) * 100;
  });

  protected readonly agoraLabel = computed(() => hhmm(this.agoraMs()));

  protected readonly subtitulo = computed(() => {
    const { ini, fim } = this.janela();
    const dia = new Date(this.agoraMs()).toLocaleDateString('pt-BR', { weekday: 'long' });
    return `${dia}, das ${new Date(ini).getHours()}h às ${new Date(fim).getHours() || 24}h`;
  });

  private inicio(it: TurnoItem): number | null {
    const iso = it.state === 'AGENDADA' ? it.scheduled_at ?? it.created_at : it.created_at;
    return iso ? new Date(iso).getTime() : null;
  }

  private fim(it: TurnoItem, agora: number): number | null {
    const iso = it.delivered_at ?? it.cancelled_at;
    if (iso) return new Date(iso).getTime();
    if (it.state === 'AGENDADA') {
      const s = this.inicio(it);
      return s === null ? null : s + 30 * 60_000;
    }
    return agora;
  }
}
