import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  Output,
  ViewChild,
  signal,
} from '@angular/core';

/**
 * Deslize para confirmar (wireframe v4 E-Ativa: "Deslize para confirmar a coleta").
 * Evita o toque acidental com a moto em movimento: só confirma ao arrastar o botão até
 * o fim (85%). Teclado e leitor de tela: Enter ou espaço no botão confirmam (a ação tem
 * rótulo explícito). Solta antes do fim e o botão volta.
 */
@Component({
  selector: 'jx-slide-confirm',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div #track class="v4-slide" role="group" [attr.aria-label]="label" [class.is-busy]="busy">
      <button
        type="button"
        class="v4-slide__knob"
        [style.transform]="'translateX(' + offset() + 'px)'"
        [class.is-dragging]="dragging()"
        [attr.aria-label]="label"
        [disabled]="busy"
        (pointerdown)="start($event)"
        (keydown.enter)="$event.preventDefault(); fire()"
        (keydown.space)="$event.preventDefault(); fire()"
      >
        »
      </button>
      <span class="v4-slide__label">{{ busy ? busyLabel : label }}</span>
    </div>
  `,
  styles: [
    `
      .v4-slide__knob { transition: transform var(--jx-motion-normal) var(--jx-motion-easing-out); }
      .v4-slide__knob.is-dragging { transition: none; cursor: grabbing; }
      .v4-slide.is-busy { opacity: 0.7; }
      @media (prefers-reduced-motion: reduce) { .v4-slide__knob { transition: none; } }
    `,
  ],
})
export class SlideConfirmComponent {
  @ViewChild('track', { static: true }) track!: ElementRef<HTMLDivElement>;
  @Input() label = 'Deslize para confirmar';
  @Input() busyLabel = 'Confirmando…';
  @Input() busy = false;
  @Output() confirmed = new EventEmitter<void>();

  protected readonly offset = signal(0);
  protected readonly dragging = signal(false);
  private startX = 0;
  private max = 0;

  protected start(ev: PointerEvent): void {
    if (this.busy) return;
    const knob = ev.currentTarget as HTMLElement;
    knob.setPointerCapture?.(ev.pointerId);
    this.startX = ev.clientX - this.offset();
    this.max = this.track.nativeElement.clientWidth - knob.clientWidth - 12;
    this.dragging.set(true);
    const move = (e: PointerEvent) => {
      this.offset.set(Math.min(this.max, Math.max(0, e.clientX - this.startX)));
    };
    const end = () => {
      knob.removeEventListener('pointermove', move);
      knob.removeEventListener('pointerup', end);
      knob.removeEventListener('pointercancel', end);
      this.dragging.set(false);
      if (this.max > 0 && this.offset() >= this.max * 0.85) {
        this.offset.set(this.max);
        this.fire();
      }
      setTimeout(() => this.offset.set(0), 350);
    };
    knob.addEventListener('pointermove', move);
    knob.addEventListener('pointerup', end);
    knob.addEventListener('pointercancel', end);
  }

  protected fire(): void {
    if (this.busy) return;
    navigator.vibrate?.(40);
    this.confirmed.emit();
  }
}
