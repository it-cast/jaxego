import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { Router } from '@angular/router';
import {
  faBell,
  faCashRegister,
  faCreditCard,
  faFileCsv,
  faFileInvoiceDollar,
  faGear,
  faMotorcycle,
  faRotateRight,
  faStar,
  faTruckFast,
  faWallet,
} from '@fortawesome/free-solid-svg-icons';
import { AuthService } from '@jaxego/core/auth/auth.service';
import {
  AppShellComponent,
  type ShellCommand,
  type ShellNavItem,
} from '@jaxego/shared/layout/app-shell.component';
import { AvisosEntregaComponent } from '../features/loja/avisos/avisos-entrega.component';
import { AvisosEntregaService } from '../features/loja/avisos/avisos-entrega.service';
import {
  LojaInsightsService,
  competenciaAtual,
  type UltimaEntrega,
} from '../features/loja/balcao/loja-insights.service';

/** Telas que a barra de comando reconhece pelo nome, além do trilho. */
const TELAS: { nome: string; path: string; termos: string }[] = [
  { nome: 'Faturas', path: '/loja/faturas', termos: 'fatura boleto taxa mensal' },
  { nome: 'Meu saldo', path: '/loja/saldo', termos: 'saldo credito recarga' },
  { nome: 'Plano', path: '/loja/plano', termos: 'plano assinatura assinar upgrade' },
];

function pareceEndereco(q: string): boolean {
  // Uma palavra de logradouro, ou texto com letras e um número ("Barbosa 210").
  return (
    /\b(rua|r\.|av|av\.|avenida|travessa|tv\.?|estrada|praça|praca|alameda|rodovia)\b/i.test(q) ||
    (/[a-zà-ú]{3,}/i.test(q) && /\d/.test(q) && q.length >= 6)
  );
}

/** Shell da loja — wrapper do jx-app-shell (layout v4: trilho + barra de comando). */
@Component({
  selector: 'jx-loja-shell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppShellComponent, AvisosEntregaComponent],
  template: `
    <jx-app-shell
      surfaceLabel="Loja"
      navAriaLabel="Navegação da loja"
      [nav]="nav"
      [commands]="commands()"
      [contextTitle]="tradeName()"
      [contextSubtitle]="neighborhood()"
      (logout)="logout()"
    />
    <jx-avisos-entrega />
    @if (ultimoAcesso(); as ua) {
      <div class="jx-acesso" role="status">
        <span>Último acesso desta conta: {{ ua }}. Se não foi você, troque a senha.</span>
        <button type="button" class="jx-acesso__ok" (click)="fecharAcesso()">Entendi</button>
      </div>
    }
  `,
  styles: [
    `
      .jx-acesso {
        position: fixed;
        left: 50%;
        bottom: var(--jx-space-4);
        transform: translateX(-50%);
        z-index: 40;
        display: flex;
        align-items: center;
        gap: var(--jx-space-3);
        max-width: min(640px, calc(100vw - 2 * var(--jx-space-4)));
        padding: var(--jx-space-3) var(--jx-space-4);
        border: 1px solid var(--border-strong);
        border-radius: var(--jx-radius-lg);
        background: var(--surface-elevated);
        color: var(--text);
        font-size: var(--jx-text-sm);
        box-shadow: var(--shadow-lg, 0 8px 24px rgb(0 0 0 / 0.18));
      }
      .jx-acesso__ok {
        min-height: 36px;
        padding: 0 var(--jx-space-3);
        border: 1px solid var(--border-strong);
        border-radius: var(--jx-radius-md);
        background: var(--surface);
        color: var(--text);
        font: inherit;
        font-weight: var(--jx-weight-semibold);
        cursor: pointer;
      }
      .jx-acesso__ok:focus-visible {
        outline: none;
        box-shadow: var(--focus-ring);
      }
    `,
  ],
})
export class LojaShellComponent implements OnDestroy {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly insights = inject(LojaInsightsService);
  /** Som + aviso quando o entregador aceita, coleta ou entrega. */
  private readonly avisos = inject(AvisosEntregaService);

  private readonly ultima = signal<UltimaEntrega | null>(null);

  /** "ontem, 20:10" — o login anterior desta conta, mostrado uma vez por entrada. */
  protected readonly ultimoAcesso = computed(() => {
    const iso = this.auth.previousLoginAt();
    if (!iso) return null;
    const d = new Date(iso);
    const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const dias = Math.round(
      (new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86_400_000,
    );
    if (dias === 0) return `hoje, ${hora}`;
    if (dias === 1) return `ontem, ${hora}`;
    return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}, ${hora}`;
  });

  protected fecharAcesso(): void {
    this.auth.dismissPreviousLogin();
  }

  constructor() {
    effect(() => {
      if (!this.auth.isAuthenticated()) {
        this.avisos.stop();
        void this.router.navigate(['/entrar']);
      } else {
        this.avisos.start();
      }
    });
    // "Repetir a última entrega": recarrega quando uma entrega muda de estado.
    effect(() => {
      this.avisos.versao();
      if (!this.auth.isAuthenticated()) return;
      untracked(() => void this.loadUltima());
    });
  }

  ngOnDestroy(): void {
    this.avisos.stop();
  }

  protected readonly tradeName = computed(() => this.auth.me()?.trade_name ?? '');
  protected readonly neighborhood = computed(() => this.auth.me()?.address_neighborhood ?? '');

  protected readonly nav: ShellNavItem[] = [
    { path: '/loja/painel', label: 'Balcão', icon: faCashRegister },
    { path: '/loja/chamar', label: 'Chamar entregador', shortLabel: 'Chamar', icon: faMotorcycle },
    { path: '/loja/entregas', label: 'Entregas', icon: faTruckFast },
    { path: '/loja/favoritos', label: 'Favoritos/Bloqueados', shortLabel: 'Favoritos', icon: faStar },
    { path: '/loja/financeiro', label: 'Financeiro', icon: faFileInvoiceDollar },
    { path: '/loja/config', label: 'Configurações', shortLabel: 'Ajustes', icon: faGear },
  ];

  /** Ações da loja na barra de comando (Ctrl K), além das telas do trilho. */
  protected readonly commands = computed<ShellCommand[]>(() => {
    const out: ShellCommand[] = [
      {
        id: 'loja:abrir-entrega',
        label: '',
        fromQuery: (q) => {
          const m = /^#?\s*(\d{1,9})$/.exec(q.trim());
          if (!m) return null;
          return {
            id: `loja:entrega:${m[1]}`,
            label: `Abrir entrega #${m[1]}`,
            hint: 'Entrega',
            icon: faTruckFast,
            run: () => void this.router.navigate(['/loja/entregas', Number(m[1])]),
          };
        },
      },
      {
        id: 'loja:chamar-para',
        label: '',
        fromQuery: (q) => {
          const texto = q.trim();
          if (!pareceEndereco(texto)) return null;
          return {
            id: 'loja:chamar-para:gerado',
            label: `Chamar entregador para ${texto}`,
            hint: 'Enter',
            icon: faMotorcycle,
            run: () => void this.router.navigate(['/loja/chamar'], { queryParams: { para: texto } }),
          };
        },
      },
      {
        id: 'loja:chamar',
        label: 'Chamar entregador',
        hint: 'Nova entrega',
        path: '/loja/chamar',
        icon: faMotorcycle,
        keywords: 'nova entrega pedir motoboy frete chamar',
      },
    ];
    const u = this.ultima();
    if (u) {
      const quem = u.recipient_name ? ` para ${u.recipient_name}` : '';
      const quando = u.created_at
        ? new Date(u.created_at).toLocaleString('pt-BR', { weekday: 'short', hour: '2-digit', minute: '2-digit' })
        : '';
      out.push({
        id: 'loja:repetir',
        label: `Repetir a última entrega${quem}`,
        hint: [quando, u.neighborhood_name].filter(Boolean).join(', '),
        icon: faRotateRight,
        keywords: `repetir ultima de novo ${u.recipient_name ?? ''} ${u.neighborhood_name ?? ''} ${u.dropoff_address}`,
        run: () =>
          void this.router.navigate(['/loja/chamar'], { queryParams: { repetir: u.id } }),
      });
    }
    out.push(
      ...TELAS.map<ShellCommand>((t) => ({
        id: `loja:tela:${t.path}`,
        label: `Ir para ${t.nome}`,
        hint: 'Loja',
        path: t.path,
        icon: t.path.endsWith('saldo') ? faWallet : t.path.endsWith('plano') ? faCreditCard : faFileInvoiceDollar,
        keywords: t.termos,
      })),
      {
        id: 'loja:csv',
        label: 'Exportar o financeiro do mês (CSV)',
        hint: 'Financeiro',
        icon: faFileCsv,
        keywords: 'csv planilha excel exportar relatorio',
        run: () => void this.insights.exportCsv(competenciaAtual()),
      },
      {
        id: 'loja:avisos',
        label: 'Ver entregas em andamento',
        hint: 'Balcão',
        path: '/loja/painel',
        icon: faBell,
        keywords: 'avisos fila andamento agora',
      },
    );
    return out;
  });

  private async loadUltima(): Promise<void> {
    try {
      this.ultima.set((await this.insights.turno()).last_delivery);
    } catch {
      /* sem a sugestão; o resto da barra funciona */
    }
  }

  protected async logout(): Promise<void> {
    await this.auth.logout();
    void this.router.navigate(['/entrar']);
  }
}
