import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  faTowerBroadcast,
  faGear,
  faLayerGroup,
  faScaleBalanced,
  faPlug,
  faStore,
  faPeopleGroup,
  faMapPin,
  faRoute,
  faTruckFast,
  faUsers,
} from '@fortawesome/free-solid-svg-icons';
import { AuthService } from '@jaxego/core/auth/auth.service';
import {
  AppShellComponent,
  type ShellCommand,
  type ShellNavItem,
} from '@jaxego/shared/layout/app-shell.component';

/**
 * Admin de área shell — wrapper do jx-app-shell (layout v4, wireframes Area-*).
 * Trilho na ordem do wireframe: Torre, Pessoas, Zonas, Entregas, Integrações,
 * Rastro, Ajustes. Lojas, equipes, bairros e recursos de suspensão continuam
 * acessíveis pelas telas (chips de Pessoas e Zonas) e pela barra de comando.
 * "Cadastros" (KYC) não entra no trilho da área: quem revisa é a equipe
 * (CORRECAO-255); a torre avisa quando há fila parada há mais de 24 h.
 */
@Component({
  selector: 'jx-admin-shell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppShellComponent],
  template: `
    <jx-app-shell
      surfaceLabel="Admin de área"
      navAriaLabel="Navegação do admin"
      [nav]="links"
      [commands]="commands"
      (logout)="logout()"
    />
  `,
})
export class AdminShellComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly links: ShellNavItem[] = [
    { path: 'torre', label: 'Torre de controle', shortLabel: 'Torre', icon: faTowerBroadcast },
    { path: 'pessoas', label: 'Pessoas e disputas', shortLabel: 'Pessoas', icon: faUsers },
    { path: 'zonas', label: 'Zonas e pisos', shortLabel: 'Zonas', icon: faLayerGroup },
    { path: 'entregas', label: 'Entregas', icon: faTruckFast },
    { path: 'api-keys', label: 'Integrações', shortLabel: 'Integrações', icon: faPlug },
    { path: 'rastro', label: 'Rastro', icon: faRoute },
    { path: 'config', label: 'Configurações', shortLabel: 'Ajustes', icon: faGear },
  ];

  protected readonly commands: ShellCommand[] = [
    { id: 'lojas', label: 'Lojas da área', hint: 'Pessoas', path: 'lojas', icon: faStore, keywords: 'comerciantes' },
    { id: 'equipes', label: 'Equipes de entregadores', hint: 'Pessoas', path: 'equipes', icon: faPeopleGroup, keywords: 'times' },
    { id: 'bairros', label: 'Bairros do catálogo', hint: 'Zonas', path: 'bairros', icon: faMapPin },
    { id: 'recursos', label: 'Disputas e recursos de suspensão', hint: 'Pessoas', path: 'disputas', icon: faScaleBalanced, keywords: 'suspensao apelacao' },
    { id: 'editar-zonas', label: 'Desenhar ou editar zonas', hint: 'Zonas', path: 'zonas/editar', icon: faLayerGroup, keywords: 'poligono vertices' },
  ];

  protected async logout(): Promise<void> {
    await this.auth.logout();
    void this.router.navigate(['/admin/entrar']);
  }
}
