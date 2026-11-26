import { ChangeDetectionStrategy, Component, OnDestroy, computed, effect, inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  faGauge,
  faTruckFast,
  faStar,
  faFileInvoiceDollar,
  faCreditCard,
  faGear,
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

/** Shell da loja — wrapper do jx-app-shell (redesign v3 §6.1). */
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
      [commands]="commands"
      [contextTitle]="tradeName()"
      [contextSubtitle]="neighborhood()"
      (logout)="logout()"
    />
    <jx-avisos-entrega />
  `,
})
export class LojaShellComponent implements OnDestroy {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  /** Som + aviso quando o entregador aceita, coleta ou entrega. */
  private readonly avisos = inject(AvisosEntregaService);

  constructor() {
    effect(() => {
      if (!this.auth.isAuthenticated()) {
        this.avisos.stop();
        void this.router.navigate(['/entrar']);
      } else {
        this.avisos.start();
      }
    });
  }

  ngOnDestroy(): void {
    this.avisos.stop();
  }

  protected readonly tradeName = computed(() => this.auth.me()?.trade_name ?? '');
  protected readonly neighborhood = computed(() => this.auth.me()?.address_neighborhood ?? '');

  protected readonly nav: ShellNavItem[] = [
    { path: '/loja/painel', label: 'Painel', icon: faGauge },
    { path: '/loja/entregas', label: 'Entregas', icon: faTruckFast },
    { path: '/loja/favoritos', label: 'Favoritos/Bloqueados', shortLabel: 'Favoritos', icon: faStar },
    { path: '/loja/faturas', label: 'Faturas', icon: faFileInvoiceDollar },
    { path: '/loja/saldo', label: 'Meu saldo', shortLabel: 'Saldo', icon: faWallet },
    { path: '/loja/plano', label: 'Plano', icon: faCreditCard },
    { path: '/loja/config', label: 'Configurações', shortLabel: 'Ajustes', icon: faGear },
  ];

  /** Ações da loja na barra de comando (Ctrl K), além das telas do trilho. */
  protected readonly commands: ShellCommand[] = [
    {
      id: 'loja:chamar',
      label: 'Chamar entregador',
      hint: 'Nova entrega',
      path: '/loja/entregas/nova',
      icon: faTruckFast,
      keywords: 'nova entrega pedir motoboy frete',
    },
  ];

  protected async logout(): Promise<void> {
    await this.auth.logout();
    void this.router.navigate(['/entrar']);
  }
}
