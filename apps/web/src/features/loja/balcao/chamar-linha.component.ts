import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';

type Pacote = 'P' | 'M' | 'G';
const PROXIMO: Record<Pacote, Pacote> = { P: 'M', M: 'G', G: 'P' };

/**
 * "Chamar em uma linha" (layout v4, Loja · Balcão): o endereço, se o entregador
 * cobra na entrega e o tamanho do pacote. Enter leva para Chamar entregador com
 * tudo preenchido (a tela completa confere bairro, cliente e quem atende).
 */
@Component({
  selector: 'jx-chamar-linha',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="jx-linha" (submit)="$event.preventDefault(); chamar()" aria-label="Chamar em uma linha">
      <label class="jx-linha__label" for="jx-linha-dst">Chamar em uma linha</label>
      <input
        id="jx-linha-dst"
        class="jx-linha__input"
        type="text"
        autocomplete="street-address"
        placeholder="Para onde vai? Rua, número, bairro"
        [value]="destino()"
        (input)="destino.set($any($event.target).value)"
      />
      <button
        type="button"
        class="jx-linha__chip"
        [class.jx-linha__chip--on]="cobrar()"
        [attr.aria-pressed]="cobrar()"
        (click)="cobrar.set(!cobrar())"
      >Cobrar na entrega</button>
      <button
        type="button"
        class="jx-linha__chip jx-linha__chip--on"
        [attr.aria-label]="'Pacote ' + pacote() + ', trocar tamanho'"
        (click)="pacote.set(proximo(pacote()))"
      >Pacote {{ pacote() }}</button>
      @if (aPartirDe()) {
        <span class="jx-linha__price">a partir de {{ aPartirDe() }}</span>
      }
      <button type="submit" class="jx-linha__cta">Chamar entregador</button>
    </form>
  `,
  styleUrl: './chamar-linha.component.scss',
})
export class ChamarLinhaComponent {
  private readonly router = inject(Router);
  /** Texto pronto ("R$ 6,00") do frete mais baixo da área, quando conhecido. */
  readonly aPartirDe = input<string | null>(null);

  protected readonly destino = signal('');
  protected readonly cobrar = signal(false);
  protected readonly pacote = signal<Pacote>('P');

  protected proximo(p: Pacote): Pacote {
    return PROXIMO[p];
  }

  protected chamar(): void {
    const para = this.destino().trim();
    void this.router.navigate(['/loja/chamar'], {
      queryParams: {
        para: para || null,
        cobrar: this.cobrar() ? '1' : null,
        pacote: this.pacote(),
      },
    });
  }
}
