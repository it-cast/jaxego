import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  ActivatedRoute,
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
} from '@angular/router';
import { FaIconComponent } from '@fortawesome/angular-fontawesome';
import {
  faBars,
  faMagnifyingGlass,
  faMoon,
  faRightFromBracket,
  faSun,
  faXmark,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons';
import { ThemeService } from '@jaxego/core/theme/theme.service';
import { CommandPaletteComponent, type ShellCommand } from './command-palette.component';

export type { ShellCommand } from './command-palette.component';

export interface ShellNavItem {
  path: string;
  label: string;
  icon: IconDefinition;
  /** Rótulo curto para o trilho de 88px. Sem ele, usa `label`. */
  shortLabel?: string;
}

/**
 * jx-app-shell — shell web unificado, layout v4 (wireframes/v4, DEC-008).
 *
 * Serve loja, admin de área, equipe e plataforma: cada shell de perfil é um wrapper
 * fino que só informa a navegação e o contexto.
 *
 * - ≥ 960px: trilho azul-noite de 88px (ícone sobre rótulo) + barra superior com o
 *   contexto (loja/área) e o botão da barra de comando. A largura que a sidebar de
 *   264px ocupava volta para o conteúdo (mapas, tabelas, régua).
 * - < 960px: barra superior + gaveta com overlay (rótulos completos).
 * - Ctrl/⌘+K abre a barra de comando: toda tela do trilho, tema e sair, mais os
 *   `commands` que o perfil informar.
 */
@Component({
  selector: 'jx-app-shell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, FaIconComponent, CommandPaletteComponent],
  templateUrl: './app-shell.component.html',
  styleUrl: './app-shell.component.scss',
})
export class AppShellComponent {
  private readonly theme = inject(ThemeService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /** Perfil exibido junto ao contexto ("Loja", "Admin de área"…). */
  readonly surfaceLabel = input.required<string>();
  readonly nav = input.required<ShellNavItem[]>();
  /** Nome da loja/área na barra superior. Vazio = só a marca. */
  readonly contextTitle = input<string>('');
  readonly contextSubtitle = input<string>('');
  readonly navAriaLabel = input<string>('Navegação principal');
  /** Ações próprias do perfil na barra de comando (ex.: "Chamar entregador"). */
  readonly commands = input<ShellCommand[]>([]);

  readonly logout = output<void>();

  protected readonly menuOpen = signal(false);
  protected readonly paletteOpen = signal(false);
  protected readonly isDark = computed(() => this.theme.theme() === 'dark');

  /** Ações do perfil primeiro, depois as telas do trilho, depois conta. */
  protected readonly paletteCommands = computed<ShellCommand[]>(() => [
    ...this.commands(),
    ...this.nav().map<ShellCommand>((item) => ({
      id: `nav:${item.path}`,
      label: `Ir para ${item.label}`,
      hint: this.surfaceLabel(),
      path: item.path,
      icon: item.icon,
    })),
    {
      id: 'conta:tema',
      label: this.isDark() ? 'Usar tema claro' : 'Usar tema escuro',
      hint: 'Aparência',
      icon: this.isDark() ? faSun : faMoon,
      keywords: 'dark light escuro claro tema',
      run: () => this.toggleTheme(),
    },
    {
      id: 'conta:sair',
      label: 'Sair da conta',
      hint: 'Conta',
      icon: faRightFromBracket,
      keywords: 'logout deslogar',
      run: () => this.logout.emit(),
    },
  ]);

  protected readonly iconBars = faBars;
  protected readonly iconClose = faXmark;
  protected readonly iconLogout = faRightFromBracket;
  protected readonly iconSun = faSun;
  protected readonly iconMoon = faMoon;
  protected readonly iconSearch = faMagnifyingGlass;

  protected toggleTheme(): void {
    this.theme.toggle();
  }

  protected closeMenu(): void {
    this.menuOpen.set(false);
  }

  protected runCommand(cmd: ShellCommand): void {
    this.paletteOpen.set(false);
    if (cmd.run) {
      cmd.run();
    } else if (cmd.path) {
      // Mesma resolução do routerLink do trilho: relativa à rota do shell.
      void this.router.navigate([cmd.path], { relativeTo: this.route });
    }
  }

  @HostListener('document:keydown', ['$event'])
  protected onKeydown(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      this.menuOpen.set(false);
      this.paletteOpen.update((aberta) => !aberta);
    } else if (event.key === 'Escape' && this.menuOpen()) {
      this.menuOpen.set(false);
    }
  }
}
