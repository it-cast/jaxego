import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FaIconComponent } from '@fortawesome/angular-fontawesome';
import { faMagnifyingGlass, type IconDefinition } from '@fortawesome/free-solid-svg-icons';

/** Um comando da barra: navega (`path`) ou executa (`run`). */
export interface ShellCommand {
  id: string;
  label: string;
  /** Texto secundário à direita ("Loja", "Conta"…). */
  hint?: string;
  /** Rota (relativa ao shell ou absoluta). Ignorada quando há `run`. */
  path?: string;
  run?: () => void;
  icon?: IconDefinition;
  /** Termos extras de busca, além do rótulo. */
  keywords?: string;
  /**
   * Gerador: em vez de aparecer na lista, transforma o texto digitado num comando
   * (ex.: "#4821" → "Abrir entrega #4821"; "Rua Cel. Barbosa, 210" → "Chamar
   * entregador para Rua Cel. Barbosa, 210"). Devolve null quando não se aplica.
   * Os comandos gerados vêm antes dos demais.
   */
  fromQuery?: (query: string) => ShellCommand | null;
}

/** Minúsculas, sem acento: "Configurações" casa com "configuracoes". */
function normalizar(texto: string): string {
  return texto
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

/**
 * jx-command-palette — barra de comando do shell web (layout v4).
 *
 * Abre com Ctrl/⌘+K (o atalho vive no jx-app-shell) e leva a qualquer tela ou ação
 * sem passar pelo trilho. Padrão combobox + listbox (WAI-ARIA): o foco fica no campo,
 * a opção ativa é anunciada por `aria-activedescendant`; ↑/↓ escolhem, Enter abre,
 * Esc fecha e o foco volta para quem abriu. Tokens apenas — sem hex (Gate 2).
 */
@Component({
  selector: 'jx-command-palette',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FaIconComponent],
  template: `
    @if (open()) {
      <div class="jx-cmd__backdrop" aria-hidden="true" (click)="closed.emit()"></div>
      <div
        class="jx-cmd"
        role="dialog"
        aria-modal="true"
        aria-label="Barra de comando"
        (keydown)="onKey($event)"
      >
        <div class="jx-cmd__field">
          <fa-icon class="jx-cmd__search" [icon]="iconSearch" aria-hidden="true" />
          <input
            #field
            type="text"
            class="jx-cmd__input"
            role="combobox"
            aria-expanded="true"
            aria-controls="jx-cmd-list"
            aria-autocomplete="list"
            aria-label="Buscar ou dar um comando"
            [attr.aria-activedescendant]="results().length ? 'jx-cmd-opt-' + active() : null"
            autocomplete="off"
            spellcheck="false"
            [attr.placeholder]="placeholder()"
            [value]="query()"
            (input)="onInput($event)"
          />
          <kbd class="jx-cmd__kbd">Esc</kbd>
        </div>
        <div id="jx-cmd-list" class="jx-cmd__list" role="listbox" aria-label="Resultados">
          @for (cmd of results(); track cmd.id; let i = $index) {
            <button
              type="button"
              role="option"
              tabindex="-1"
              class="jx-cmd__opt"
              [id]="'jx-cmd-opt-' + i"
              [class.jx-cmd__opt--on]="i === active()"
              [attr.aria-selected]="i === active()"
              (click)="picked.emit(cmd)"
              (mousemove)="active.set(i)"
            >
              <span class="jx-cmd__opt-icon">
                @if (cmd.icon) {
                  <fa-icon [icon]="cmd.icon" [fixedWidth]="true" aria-hidden="true" />
                }
              </span>
              <span class="jx-cmd__label">{{ cmd.label }}</span>
              @if (cmd.hint) {
                <span class="jx-cmd__hint">{{ cmd.hint }}</span>
              }
            </button>
          } @empty {
            <p class="jx-cmd__empty">
              Nada encontrado para “{{ query() }}”. {{ emptyHint() }}
            </p>
          }
        </div>
        <p class="jx-cmd__foot" aria-hidden="true">
          <kbd class="jx-cmd__kbd">↑</kbd><kbd class="jx-cmd__kbd">↓</kbd> escolher
          <kbd class="jx-cmd__kbd">Enter</kbd> abrir
        </p>
      </div>
    }
  `,
  styleUrl: './command-palette.component.scss',
})
export class CommandPaletteComponent {
  readonly open = input(false);
  readonly commands = input<ShellCommand[]>([]);
  readonly placeholder = input('Digite o nome de uma tela ou ação');
  readonly emptyHint = input('Tente o nome de uma tela, como “entregas”.');

  readonly closed = output<void>();
  readonly picked = output<ShellCommand>();

  protected readonly query = signal('');
  protected readonly active = signal(0);
  protected readonly iconSearch = faMagnifyingGlass;

  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  private opener: HTMLElement | null = null;

  /** Todas as palavras digitadas precisam aparecer no rótulo, na dica ou nos termos extras. */
  protected readonly results = computed(() => {
    const bruto = this.query().trim();
    const estaticos = this.commands().filter((cmd) => !cmd.fromQuery);
    const termos = normalizar(bruto).split(/\s+/).filter(Boolean);
    if (!termos.length) return estaticos;
    const gerados = this.commands()
      .map((cmd) => (cmd.fromQuery ? cmd.fromQuery(bruto) : null))
      .filter((cmd): cmd is ShellCommand => cmd !== null);
    const casados = estaticos.filter((cmd) => {
      const alvo = normalizar(`${cmd.label} ${cmd.hint ?? ''} ${cmd.keywords ?? ''}`);
      return termos.every((t) => alvo.includes(t));
    });
    return [...gerados, ...casados];
  });

  constructor() {
    effect(() => {
      const aberto = this.open();
      untracked(() => {
        if (aberto) {
          const ativo = document.activeElement;
          this.opener = ativo instanceof HTMLElement ? ativo : null;
          this.query.set('');
          this.active.set(0);
        } else {
          this.opener?.focus();
          this.opener = null;
        }
      });
    });
    // O campo só existe depois do @if renderizar: foca quando aparecer.
    effect(() => this.field()?.nativeElement.focus());
  }

  protected onInput(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
    this.active.set(0);
  }

  protected onKey(event: KeyboardEvent): void {
    const total = this.results().length;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (total) this.active.update((i) => (i + 1) % total);
        break;
      case 'ArrowUp':
        event.preventDefault();
        if (total) this.active.update((i) => (i - 1 + total) % total);
        break;
      case 'Enter': {
        event.preventDefault();
        const cmd = this.results()[this.active()];
        if (cmd) this.picked.emit(cmd);
        break;
      }
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        this.closed.emit();
        break;
      case 'Tab':
        // Diálogo modal de um campo só: o foco não sai dele.
        event.preventDefault();
        break;
    }
  }
}
