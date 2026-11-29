import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { ConfirmDialogComponent } from '@jaxego/shared/components';
import { CourierDelivery, EntregadorService } from '../entregador.service';
import { currentPosition } from '../geolocation.util';
import { EntregadorV4Service, brl, haversineM } from '../v4/v4.service';
import { checkPhotoQuality, type PhotoCheck } from './photo-quality';
import { PendingUploadService } from './pending-upload.service';
import { ProofKind, ProofService } from './proof.service';

/**
 * Comprovar a entrega (wireframe v4 E-Comprovar). Foto na hora (com conferência de brilho
 * e nitidez no aparelho), código de 4 dígitos do cliente, "recebi em dinheiro" e foto
 * guardada quando está sem sinal. O servidor decide o resultado (geofence, transição).
 *
 * proof_method (contrato D): 'photo' | 'code' | 'photo_or_code'. Valores antigos
 * ('photo_reference', 'none') continuam funcionando como antes.
 */
@Component({
  selector: 'jx-comprovacao-page',
  standalone: true,
  imports: [IonContent, RouterLink, ConfirmDialogComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-content>
      <div class="v4-screen jx-comp">
        <div class="v4-row">
          <a class="v4-btn v4-btn--ghost" routerLink="/entregador/entrega-ativa">Voltar</a>
          <span class="v4-col v4-col--tight">
            <span class="v4-sm v4-muted">Corrida <span class="v4-mono">#{{ deliveryId }}</span></span>
            <span class="v4-title jx-comp__title">Comprovar {{ kindLabel() }}</span>
          </span>
        </div>

        <div class="v4-row v4-row--wrap" role="status" aria-live="polite">
          @if (distanceM() !== null) {
            <span class="v4-chip" [class.v4-chip--ok]="nearEnough()" [class.v4-chip--warn]="!nearEnough()">
              <span class="v4-dot" [class.v4-dot--ok]="nearEnough()" [class.v4-dot--warn]="!nearEnough()"></span>
              {{ nearEnough() ? 'GPS ok' : 'GPS longe' }}, a {{ distanceM() }} m {{ kind === 'pickup' ? 'da coleta' : 'do destino' }}
            </span>
          } @else {
            <span class="v4-chip">Procurando o GPS…</span>
          }
          <span class="v4-chip">{{ clock() }}</span>
          @if (!pending.online()) {<span class="v4-chip v4-chip--warn">Sem sinal</span>}
        </div>

        @if (showTabs()) {
          <div class="v4-row" role="tablist" aria-label="Forma de comprovar">
            <button type="button" role="tab" class="v4-chip" [class.v4-chip--on]="mode() === 'photo'" [attr.aria-selected]="mode() === 'photo'" (click)="mode.set('photo')">Foto</button>
            <button type="button" role="tab" class="v4-chip" [class.v4-chip--on]="mode() === 'code'" [attr.aria-selected]="mode() === 'code'" (click)="mode.set('code')">Código do cliente</button>
          </div>
        }

        @if (mode() === 'photo') {
          <label class="v4-card jx-comp__shot" [class.has-photo]="!!previewUrl()">
            @if (previewUrl(); as url) {
              <img [src]="url" alt="Foto tirada para comprovar" />
            } @else {
              <span class="jx-comp__frame" aria-hidden="true"></span>
              <span class="v4-muted">{{ kind === 'pickup' ? 'Enquadre o pedido na loja' : 'Enquadre o pacote na porta ou na mão de quem recebeu' }}</span>
              <span class="v4-btn v4-btn--primary">Tirar a foto</span>
            }
            <input class="jx-comp__file" type="file" accept="image/*" capture="environment" (change)="onFile($event)" aria-label="Tirar a foto" />
          </label>
          @if (quality(); as q) {
            @if (!q.ok) {
              <p class="v4-note v4-note--warn" role="alert">{{ q.message }}</p>
            }
          }
          @if (previewUrl()) {
            <button type="button" class="v4-btn v4-btn--ghost" (click)="retake()">Tirar outra</button>
          }
          @if (needsReference()) {
            <div class="v4-col v4-col--tight">
              <label class="v4-label" for="refNum">Número do pedido (pergunte ao destinatário)</label>
              <input id="refNum" class="v4-input v4-input--mono" inputmode="numeric" maxlength="6" placeholder="0000"
                [value]="reference()" [disabled]="referenceValidated()" (input)="onRefInput($event)" />
              @if (refMessage(); as msg) {
                <p [class.v4-err]="!referenceValidated()" [class.v4-gain]="referenceValidated()" role="alert">{{ msg }}</p>
              }
              @if (!referenceValidated()) {
                <button type="button" class="v4-btn" [disabled]="reference().length < 3 || validatingRef()" (click)="validateReference()">
                  {{ validatingRef() ? 'Validando…' : 'Validar número' }}
                </button>
              }
            </div>
          }
        } @else {
          <div class="v4-col v4-col--tight">
            <label class="v4-label" for="jx-code-0">Peça o código de 4 dígitos ao cliente</label>
            <div class="v4-code" role="group" aria-label="Código do cliente">
              @for (i of [0, 1, 2, 3]; track i) {
                <input
                  [id]="'jx-code-' + i"
                  class="v4-input v4-input--mono"
                  inputmode="numeric"
                  autocomplete="one-time-code"
                  maxlength="1"
                  [attr.aria-label]="'Dígito ' + (i + 1)"
                  [value]="digits()[i]"
                  (input)="onDigit(i, $event)"
                  (keydown)="onDigitKey(i, $event)"
                  (paste)="onPaste($event)"
                />
              }
            </div>
            <span class="v4-sm v4-muted">O cliente vê o código no link de acompanhamento depois que você coleta.</span>
            @if (codeError(); as ce) {<p class="v4-err" role="alert">{{ ce }}</p>}
          </div>
        }

        @if (kind === 'delivery' && cashDue()) {
          <label class="v4-card v4-row jx-comp__cash">
            <input type="checkbox" [checked]="cashReceived()" (change)="cashReceived.set(!cashReceived())" />
            <span>Recebi <span class="v4-mono v4-title">{{ brl(cashDue()) }}</span> em dinheiro</span>
          </label>
        }

        <p class="v4-sm v4-muted">
          Sem sinal? A foto fica guardada no aparelho e é enviada quando a rede voltar. A hora e o GPS de agora continuam valendo.
          @if (pending.count() > 0) { <strong>Guardadas: {{ pending.count() }}.</strong> }
        </p>

        @if (error(); as e) {<p class="v4-err" role="alert">{{ e }}</p>}
        @if (lowConfidence()) {
          <p class="v4-note v4-note--warn" role="status">Não conseguimos confirmar a localização. A entrega segue para revisão da equipe, você pode concluir mesmo assim.</p>
        }

        <span class="v4-spacer"></span>
        <div class="v4-row">
          @if (kind === 'delivery') {
            <button type="button" class="v4-btn v4-btn--flex" (click)="goRefusal()">Cliente ausente</button>
          }
          <button type="button" class="v4-btn v4-btn--primary v4-btn--xl jx-comp__go" [disabled]="!canSubmit() || busy()" (click)="submit()">
            {{ busy() ? 'Enviando…' : primaryLabel() }}
          </button>
        </div>
      </div>

      @if (confirming()) {
        <jx-confirm-dialog
          title="Deseja realmente finalizar a entrega?"
          message="Confirme que a entrega foi concluída com sucesso."
          confirmLabel="Finalizar entrega"
          (confirm)="confirming.set(false); doSubmit()"
          (cancel)="confirming.set(false)"
        />
      }
    </ion-content>
  `,
  styles: [
    `
      .jx-comp { min-height: 100%; }
      .jx-comp__title { font-size: var(--jx-text-lg); }
      .jx-comp__shot {
        position: relative; min-height: 260px; flex: 1; align-items: center; justify-content: center;
        text-align: center; cursor: pointer; overflow: hidden;
      }
      .jx-comp__shot.has-photo { padding: 0; }
      .jx-comp__shot img { width: 100%; height: 100%; max-height: 360px; object-fit: cover; }
      .jx-comp__frame { width: 70%; height: 60%; min-height: 120px; border: 2px solid var(--text); border-radius: var(--jx-radius-lg); }
      .jx-comp__file { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
      .jx-comp__cash { min-height: 52px; }
      .jx-comp__cash input { width: 22px; height: 22px; }
      .jx-comp__go { flex: 1.6; }
    `,
  ],
})
export class ComprovacaoPage implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly proof = inject(ProofService);
  private readonly entregador = inject(EntregadorService);
  private readonly v4 = inject(EntregadorV4Service);
  private readonly auth = inject(AuthService);
  protected readonly pending = inject(PendingUploadService);
  protected readonly brl = brl;

  protected deliveryId = 0;
  protected kind: ProofKind = 'pickup';

  protected readonly delivery = signal<CourierDelivery | null>(null);
  protected readonly mode = signal<'photo' | 'code'>('photo');
  protected readonly previewUrl = signal<string | null>(null);
  protected readonly quality = signal<PhotoCheck | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly codeError = signal<string | null>(null);
  protected readonly lowConfidence = signal(false);
  protected readonly busy = signal(false);
  protected readonly confirming = signal(false);
  protected readonly cashReceived = signal(false);
  protected readonly digits = signal<string[]>(['', '', '', '']);
  protected readonly distanceM = signal<number | null>(null);
  protected readonly clock = signal(this.now());

  protected readonly reference = signal('');
  protected readonly referenceValidated = signal(false);
  protected readonly validatingRef = signal(false);
  protected readonly refMessage = signal<string | null>(null);

  private file: File | null = null;
  private lat: number | null = null;
  private lng: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly onOnline = () => void this.drainPending();

  protected readonly proofMethod = computed(() => this.delivery()?.proof_method ?? 'photo');
  protected readonly showTabs = computed(() => this.kind === 'delivery' && this.proofMethod() === 'photo_or_code');
  protected readonly cashDue = computed(() => {
    const d = this.delivery();
    return d?.receipt_method === 'dinheiro' ? (d.price_cents ?? null) : null;
  });
  protected readonly nearEnough = computed(() => (this.distanceM() ?? 9999) <= 150);
  protected readonly code = computed(() => this.digits().join(''));

  async ngOnInit(): Promise<void> {
    this.deliveryId = Number(this.route.snapshot.paramMap.get('id') ?? 0);
    this.kind = (this.route.snapshot.paramMap.get('kind') as ProofKind) ?? 'pickup';
    this.timer = setInterval(() => this.clock.set(this.now()), 30000);
    window.addEventListener('online', this.onOnline);
    await this.load();
    void this.locate();
  }

  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    window.removeEventListener('online', this.onOnline);
    const url = this.previewUrl();
    if (url) URL.revokeObjectURL(url);
  }

  private now(): string {
    return new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }

  private async load(): Promise<void> {
    const cid = this.auth.me()?.courier_id;
    if (!cid) return;
    try {
      const d = await this.entregador.getDelivery(cid, this.deliveryId);
      this.delivery.set(d);
      if (this.kind === 'delivery' && d.proof_method === 'code') this.mode.set('code');
    } catch {
      /* segue com o padrão: foto */
    }
  }

  private async locate(): Promise<void> {
    const p = await currentPosition();
    if (!p) return;
    this.lat = p.lat;
    this.lng = p.lng;
    const d = this.delivery();
    const t =
      this.kind === 'pickup'
        ? d?.pickup_lat != null && d.pickup_lng != null ? { lat: d.pickup_lat, lng: d.pickup_lng } : null
        : d?.dropoff_lat != null && d.dropoff_lng != null ? { lat: d.dropoff_lat, lng: d.dropoff_lng } : null;
    if (t) this.distanceM.set(Math.round(haversineM(p, t)));
  }

  protected kindLabel(): string {
    return { pickup: 'a coleta', delivery: 'a entrega', refusal: 'a recusa' }[this.kind];
  }

  protected needsReference(): boolean {
    return this.kind === 'delivery' && this.proofMethod() === 'photo_reference';
  }

  protected primaryLabel(): string {
    return this.kind === 'delivery' ? 'Finalizar entrega' : 'Enviar foto';
  }

  protected canSubmit(): boolean {
    if (this.mode() === 'code') return /^\d{4}$/.test(this.code());
    if (!this.file) return false;
    if (this.needsReference() && !this.referenceValidated()) return false;
    return true;
  }

  // ---- foto ----------------------------------------------------------------
  protected async onFile(ev: Event): Promise<void> {
    const f = (ev.target as HTMLInputElement).files?.[0];
    if (!f) return;
    this.error.set(null);
    if (f.size > 10 * 1024 * 1024) {
      this.error.set('A imagem é muito grande (máximo 10 MB). Tire outra foto.');
      return;
    }
    const old = this.previewUrl();
    if (old) URL.revokeObjectURL(old);
    this.file = f;
    this.previewUrl.set(URL.createObjectURL(f));
    this.quality.set(await checkPhotoQuality(f));
    void this.locate();
  }

  protected retake(): void {
    const old = this.previewUrl();
    if (old) URL.revokeObjectURL(old);
    this.file = null;
    this.previewUrl.set(null);
    this.quality.set(null);
  }

  protected onRefInput(e: Event): void {
    this.reference.set((e.target as HTMLInputElement).value);
    this.refMessage.set(null);
    this.referenceValidated.set(false);
  }

  protected async validateReference(): Promise<void> {
    const ref = this.reference().trim();
    if (ref.length < 3) return;
    this.validatingRef.set(true);
    try {
      const ok = await this.proof.validateReference(this.deliveryId, ref);
      this.referenceValidated.set(ok);
      this.refMessage.set(ok ? 'Número do pedido correto.' : 'Número do pedido incorreto. Verifique e tente de novo.');
    } catch {
      this.refMessage.set('Erro ao validar. Tente de novo.');
    } finally {
      this.validatingRef.set(false);
    }
  }

  // ---- código --------------------------------------------------------------
  protected onDigit(i: number, ev: Event): void {
    const el = ev.target as HTMLInputElement;
    const v = el.value.replace(/\D/g, '').slice(-1);
    el.value = v;
    this.digits.update((d) => d.map((x, k) => (k === i ? v : x)));
    this.codeError.set(null);
    if (v && i < 3) this.focusDigit(i + 1);
  }

  protected onDigitKey(i: number, ev: KeyboardEvent): void {
    if (ev.key === 'Backspace' && !this.digits()[i] && i > 0) this.focusDigit(i - 1);
  }

  protected onPaste(ev: ClipboardEvent): void {
    const t = (ev.clipboardData?.getData('text') ?? '').replace(/\D/g, '').slice(0, 4);
    if (!t) return;
    ev.preventDefault();
    this.digits.set([0, 1, 2, 3].map((i) => t[i] ?? ''));
  }

  private focusDigit(i: number): void {
    (document.getElementById('jx-code-' + i) as HTMLInputElement | null)?.focus();
  }

  // ---- envio ---------------------------------------------------------------
  protected submit(): void {
    if (this.kind === 'delivery' && this.mode() === 'photo') this.confirming.set(true);
    else void this.doSubmit();
  }

  protected goRefusal(): void {
    void this.router.navigate(['/entregador/entrega', this.deliveryId, 'comprovar', 'refusal']);
  }

  protected async doSubmit(): Promise<void> {
    if (this.busy() || !this.canSubmit()) return;
    this.busy.set(true);
    this.error.set(null);
    this.codeError.set(null);
    try {
      if (this.mode() === 'code') {
        await this.v4.confirmCode(this.deliveryId, this.code());
        await this.afterDelivered();
        return;
      }
      const file = this.file!;
      if (!this.pending.online()) {
        this.pending.enqueue({ deliveryId: this.deliveryId, proofKind: this.kind, file, lat: this.lat, lng: this.lng });
        this.error.set('Sem sinal. A foto ficou guardada no aparelho e vai sozinha quando a rede voltar.');
        return;
      }
      const res = await this.proof.submitPhoto(this.deliveryId, this.kind, file, this.lat, this.lng);
      this.lowConfidence.set(res.low_confidence);
      if (this.kind === 'pickup') {
        void this.router.navigate(['/entregador/entrega-ativa']);
      } else if (this.kind === 'refusal') {
        void this.router.navigate(['/entregador/entrega', this.deliveryId, 'concluida']);
      } else {
        await this.afterDelivered();
      }
    } catch (err) {
      this.handleError(err);
    } finally {
      this.busy.set(false);
    }
  }

  private async afterDelivered(): Promise<void> {
    const due = this.cashDue();
    if (this.cashReceived() && due) {
      try {
        await this.proof.confirmPayment(this.deliveryId, 'cash', due);
      } catch {
        /* a entrega já foi concluída; o recibo em dinheiro pode ser confirmado depois */
      }
    }
    void this.router.navigate(['/entregador/entrega', this.deliveryId, 'concluida']);
  }

  private handleError(err: unknown): void {
    const e = err as { status?: number; error?: { detail?: unknown } };
    if (this.mode() === 'code') {
      if (e.status === 422) this.codeError.set('Código errado. Peça de novo ao cliente.');
      else if (e.status === 429) this.codeError.set('Muitas tentativas. Use a foto ou espere um pouco.');
      else this.error.set('Não deu para confirmar o código agora. Tente de novo.');
      return;
    }
    if (e.status === 413 || e.status === 400) this.error.set('A imagem é muito grande. Tire outra foto.');
    else this.error.set('Não foi possível enviar agora. Tente de novo.');
  }

  private async drainPending(): Promise<void> {
    await this.pending.drain(async (item) => {
      try {
        await this.proof.submitPhoto(item.deliveryId, item.proofKind, item.file, item.lat, item.lng);
        if (item.deliveryId === this.deliveryId) {
          void this.router.navigate(
            item.proofKind === 'pickup' ? ['/entregador/entrega-ativa'] : ['/entregador/entrega', item.deliveryId, 'concluida'],
          );
        }
        return true;
      } catch {
        return false;
      }
    });
  }
}
