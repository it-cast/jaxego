import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AuthService } from '@jaxego/core/auth/auth.service';
import type { ApiErrorEnvelope } from '@jaxego/core/auth/auth.models';

const SENHA_MIN = 10;

/**
 * Trocar a senha (wireframe v4 E-Esqueci): e-mail, código de 6 dígitos (com "Colar código" e
 * reenvio em 60 s) e senha nova com medidor. Ao trocar, o servidor encerra os outros aparelhos.
 * Enquanto não há envio de e-mail, a API devolve o código e a tela o mostra (provisório).
 */
@Component({
  selector: 'jx-app-esqueci-senha',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <main class="v4-screen jx-esq">
      <div class="v4-row">
        <a class="v4-btn v4-btn--ghost" routerLink="/entrar">Voltar</a>
        <h1 class="v4-h1">Trocar a senha</h1>
      </div>

      <ol class="v4-line" aria-label="Etapas">
        <li [class.is-done]="step() !== 'email'" [class.is-now]="step() === 'email'">E-mail</li>
        <li [class.is-done]="step() === 'done'" [class.is-now]="step() === 'code'">Código e senha</li>
        <li [class.is-now]="step() === 'done'">Pronto</li>
      </ol>

      @if (step() === 'email') {
        <form class="v4-col" (submit)="$event.preventDefault(); request()">
          <label class="v4-label" for="esq-email">E-mail da sua conta</label>
          <input id="esq-email" type="email" class="v4-input" autocomplete="email" inputmode="email" [value]="email()" (input)="email.set($any($event.target).value)" />
          @if (error()) {<p class="v4-err" role="alert">{{ error() }}</p>}
          <button type="submit" class="v4-btn v4-btn--primary v4-btn--xl" [disabled]="loading() || !email().includes('@')">{{ loading() ? 'Enviando…' : 'Mandar o código' }}</button>
        </form>
      } @else if (step() === 'code') {
        <span>Mandamos um código de 6 dígitos para <strong>{{ masked() }}</strong>. Ele vale por {{ validity() }} minutos.</span>
        @if (shownCode()) {
          <p class="v4-note v4-sm" role="status">Envio por e-mail ainda não está ligado. Seu código: <span class="v4-mono v4-title">{{ shownCode() }}</span></p>
        }
        <div class="v4-col v4-col--tight">
          <label class="v4-label" for="esq-d0">Código</label>
          <div class="v4-code" role="group" aria-label="Código de 6 dígitos">
            @for (i of idx; track i) {
              <input [id]="'esq-d' + i" inputmode="numeric" autocomplete="one-time-code" maxlength="1" [attr.aria-label]="'Dígito ' + (i + 1)" [value]="digits()[i]" (input)="onDigit(i, $event)" (keydown)="onKey(i, $event)" (paste)="onPaste($event)" />
            }
          </div>
          <div class="v4-row v4-sm">
            <span class="v4-muted">Não chegou?</span>
            @if (wait() > 0) {
              <span class="v4-mono">Reenviar em {{ clock() }}</span>
            } @else {
              <button type="button" class="v4-link" (click)="request()">Reenviar</button>
            }
            <span class="v4-spacer"></span>
            <button type="button" class="v4-link" (click)="pasteCode()">Colar código</button>
          </div>
        </div>

        <div class="v4-col v4-col--tight">
          <label class="v4-label" for="esq-p1">Senha nova</label>
          <div class="v4-row">
            <input id="esq-p1" class="v4-input v4-grow" [type]="show() ? 'text' : 'password'" autocomplete="new-password" [value]="pass()" (input)="pass.set($any($event.target).value)" />
            <button type="button" class="v4-btn v4-btn--ghost" [attr.aria-pressed]="show()" (click)="show.set(!show())">{{ show() ? 'Ocultar' : 'Mostrar' }}</button>
          </div>
        </div>
        <div class="v4-col v4-col--tight">
          <label class="v4-label" for="esq-p2">Repita a senha nova</label>
          <input id="esq-p2" class="v4-input" [type]="show() ? 'text' : 'password'" autocomplete="new-password" [value]="pass2()" (input)="pass2.set($any($event.target).value)" [attr.aria-invalid]="pass2() && pass2() !== pass() ? 'true' : null" />
          @if (pass2() && pass2() !== pass()) {<span class="v4-err">As senhas são diferentes.</span>}
        </div>
        <div class="v4-col v4-col--tight">
          <div class="v4-bar" [class.v4-bar--money]="strength() >= 100" role="progressbar" aria-label="Tamanho da senha" [attr.aria-valuenow]="strength()" aria-valuemin="0" aria-valuemax="100"><span [style.width.%]="strength()"></span></div>
          <span class="v4-sm v4-muted">Mínimo de {{ min }} caracteres. Uma frase curta funciona bem.</span>
        </div>

        @if (error(); as e) {
          <div class="v4-note v4-note--error" role="alert"><span class="v4-title">{{ e }}</span></div>
        }
        <span class="v4-spacer"></span>
        <button type="button" class="v4-btn v4-btn--primary v4-btn--xl" [disabled]="loading() || !canSave()" (click)="save()">{{ loading() ? 'Trocando…' : 'Trocar a senha e entrar' }}</button>
        <span class="v4-sm v4-muted">Ao trocar, os outros aparelhos conectados saem da conta.</span>
      } @else {
        <p class="v4-title" role="status">Senha trocada.</p>
        <a class="v4-btn v4-btn--primary v4-btn--xl" routerLink="/entrar">Entrar com a senha nova</a>
      }
    </main>
  `,
})
export class AppEsqueciSenhaPage {
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  protected readonly min = SENHA_MIN;
  protected readonly idx = [0, 1, 2, 3, 4, 5];

  protected readonly step = signal<'email' | 'code' | 'done'>('email');
  protected readonly email = signal(this.route.snapshot.queryParamMap.get('email') ?? '');
  protected readonly digits = signal<string[]>(['', '', '', '', '', '']);
  protected readonly pass = signal('');
  protected readonly pass2 = signal('');
  protected readonly show = signal(false);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly shownCode = signal<string | null>(null);
  protected readonly validity = signal(15);
  protected readonly wait = signal(0);
  private timer: ReturnType<typeof setInterval> | null = null;

  protected readonly code = computed(() => this.digits().join(''));
  protected readonly strength = computed(() => Math.min(100, Math.round((this.pass().length / SENHA_MIN) * 100)));
  protected readonly canSave = computed(
    () => /^\d{6}$/.test(this.code()) && this.pass().length >= SENHA_MIN && this.pass() === this.pass2(),
  );
  protected readonly masked = computed(() => {
    const [u, d] = this.email().trim().split('@');
    return d ? `${u.charAt(0)}***@${d}` : this.email();
  });
  protected readonly clock = computed(() => `${Math.floor(this.wait() / 60)}:${String(this.wait() % 60).padStart(2, '0')}`);

  protected async request(): Promise<void> {
    if (this.loading()) return;
    this.error.set(null);
    this.loading.set(true);
    try {
      const r = await this.auth.requestPasswordCode('entregador', this.email().trim());
      this.shownCode.set(r.code);
      this.validity.set(r.expires_in_minutes);
      this.digits.set(['', '', '', '', '', '']);
      this.step.set('code');
      this.startWait(60);
      queueMicrotask(() => document.getElementById('esq-d0')?.focus());
    } catch (e) {
      this.fail(e);
    } finally {
      this.loading.set(false);
    }
  }

  private startWait(s: number): void {
    if (this.timer) clearInterval(this.timer);
    this.wait.set(s);
    this.timer = setInterval(() => {
      this.wait.update((w) => Math.max(0, w - 1));
      if (this.wait() === 0 && this.timer) clearInterval(this.timer);
    }, 1000);
  }

  protected onDigit(i: number, ev: Event): void {
    const el = ev.target as HTMLInputElement;
    const v = el.value.replace(/\D/g, '').slice(-1);
    el.value = v;
    this.digits.update((d) => d.map((x, k) => (k === i ? v : x)));
    if (v && i < 5) document.getElementById('esq-d' + (i + 1))?.focus();
  }

  protected onKey(i: number, ev: KeyboardEvent): void {
    if (ev.key === 'Backspace' && !this.digits()[i] && i > 0) document.getElementById('esq-d' + (i - 1))?.focus();
  }

  protected onPaste(ev: ClipboardEvent): void {
    ev.preventDefault();
    this.fillFrom(ev.clipboardData?.getData('text') ?? '');
  }

  protected async pasteCode(): Promise<void> {
    try {
      this.fillFrom(await navigator.clipboard.readText());
    } catch {
      this.error.set('Não consegui ler a área de transferência. Cole direto no primeiro quadrado.');
    }
  }

  private fillFrom(text: string): void {
    const t = text.replace(/\D/g, '').slice(0, 6);
    if (!t) return;
    this.error.set(null);
    this.digits.set(this.idx.map((i) => t[i] ?? ''));
  }

  protected async save(): Promise<void> {
    if (this.loading() || !this.canSave()) return;
    this.error.set(null);
    this.loading.set(true);
    try {
      await this.auth.resetPassword('entregador', { email: this.email().trim(), code: this.code(), new_password: this.pass() });
      this.step.set('done');
    } catch (e) {
      this.fail(e);
    } finally {
      this.loading.set(false);
    }
  }

  private fail(e: unknown): void {
    let msg = 'Não foi possível concluir agora. Tente de novo.';
    if (e instanceof HttpErrorResponse) {
      const env = e.error as ApiErrorEnvelope | undefined;
      if (e.status === 0) msg = 'Sem conexão. Verifique sua internet e tente de novo.';
      else if (e.status === 422) msg = `Código errado ou senha curta. Confira os 6 dígitos e use ao menos ${SENHA_MIN} caracteres.`;
      else if (e.status >= 500) msg = 'Tivemos um problema aqui. Tente de novo em instantes.';
      else if (env?.error?.message) msg = env.error.message;
    }
    this.error.set(msg);
  }
}
