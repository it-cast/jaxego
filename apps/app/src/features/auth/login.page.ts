import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { CourierPrefsService, type RememberedAccount } from '../entregador/v4/prefs.service';
import { EntregadorService } from '../entregador/entregador.service';
import { whenShort } from '../entregador/v4/v4.service';

/**
 * Entrar (wireframe v4 E-Entrar): topo escuro, conta lembrada neste aparelho com o último
 * acesso, e-mail e senha com "Mostrar". Guardamos só nome, e-mail e a hora do acesso, nunca
 * a senha (antes ela ficava na sessão). A digital só entra quando houver plugin Capacitor
 * de biometria no app; hoje não há, então o botão não aparece.
 */
@Component({
  selector: 'jx-app-login',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, RouterLink],
  template: `
    <main class="v4-stage jx-login" [attr.aria-busy]="loading()">
      <header class="v4-dark jx-login__top">
        <span class="v4-title">Jaxegô</span>
        <h1 class="v4-h1">Entre e fique online</h1>
        <span class="v4-muted">O frete é 100% seu.</span>
      </header>

      <form class="v4-screen jx-login__form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        @if (account(); as a) {
          <div class="v4-card v4-row">
            <span class="v4-pin v4-pin--brand jx-login__av" aria-hidden="true">{{ a.firstName.charAt(0).toUpperCase() }}</span>
            <span class="v4-col v4-col--tight v4-grow">
              <span class="v4-title">Oi, {{ a.firstName }}</span>
              <span class="v4-sm v4-muted">Último acesso: {{ lastAccess(a) }}</span>
            </span>
            <button type="button" class="v4-link" (click)="switchAccount()">Trocar conta</button>
          </div>
        }

        <div class="v4-col v4-col--tight">
          <label class="v4-label" for="email">E-mail</label>
          <input #emailInput id="email" type="email" class="v4-input" formControlName="email" inputmode="email" autocomplete="email" enterkeyhint="next" />
        </div>

        <div class="v4-col v4-col--tight">
          <label class="v4-label" for="password">Senha</label>
          <div class="v4-row">
            <input id="password" class="v4-input v4-grow" [type]="showPassword() ? 'text' : 'password'" formControlName="password" autocomplete="current-password" [attr.enterkeyhint]="totpRequired() ? 'next' : 'send'" />
            <button type="button" class="v4-btn v4-btn--ghost" (click)="showPassword.set(!showPassword())" [attr.aria-pressed]="showPassword()">{{ showPassword() ? 'Ocultar' : 'Mostrar' }}</button>
          </div>
        </div>

        @if (totpRequired()) {
          <div class="v4-col v4-col--tight" aria-live="polite">
            <label class="v4-label" for="totp">Código do app autenticador</label>
            <input #totpInput id="totp" class="v4-input v4-input--mono" formControlName="totp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" />
          </div>
        }

        <label class="v4-row">
          <input type="checkbox" [checked]="remember()" (change)="remember.set(!remember())" />
          <span>Continuar conectado neste aparelho</span>
        </label>

        @if (errorMessage()) {
          <p #errorBlock class="v4-note v4-note--error" role="alert" tabindex="-1">{{ errorMessage() }}</p>
        }

        <button type="submit" class="v4-btn v4-btn--primary v4-btn--xl" [disabled]="loading()">{{ loading() ? 'Entrando…' : 'Entrar' }}</button>
        <a class="v4-link" routerLink="/esqueci-senha" [queryParams]="resetQuery()">Esqueci minha senha</a>

        <span class="v4-spacer"></span>
        <a class="v4-btn v4-btn--xl" routerLink="/entregador/cadastro">Quero entregar pelo Jaxegô</a>
        <span class="v4-sm v4-muted">
          É loja? Entre pelo site. <a class="v4-link" routerLink="/termos">Termos</a> e <a class="v4-link" routerLink="/privacidade">privacidade</a>.
        </span>
      </form>
    </main>
  `,
  styles: [
    `
      .jx-login { min-height: 100dvh; display: flex; flex-direction: column; }
      .jx-login__top { padding: var(--jx-space-6) var(--jx-space-4) var(--jx-space-5); display: flex; flex-direction: column; gap: var(--jx-space-2); }
      .jx-login__form { flex: 1; }
      .jx-login__av { width: 44px; height: 44px; border-radius: 50%; }
    `,
  ],
})
export class AppLoginPage implements AfterViewInit {
  private readonly fb = inject(FormBuilder);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly prefs = inject(CourierPrefsService);
  private readonly svc = inject(EntregadorService);

  protected readonly account = signal<RememberedAccount | null>(this.prefs.rememberedAccount());
  protected readonly form = this.fb.nonNullable.group({
    email: [this.account()?.email ?? '', [Validators.required, Validators.email]],
    password: ['', [Validators.required]],
    totp: [''],
  });
  protected readonly remember = signal(true);
  protected readonly loading = signal(false);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly totpRequired = signal(false);
  protected readonly showPassword = signal(false);

  private readonly errorRef = viewChild<ElementRef<HTMLElement>>('errorBlock');
  private readonly totpRef = viewChild<ElementRef<HTMLInputElement>>('totpInput');
  private readonly emailRef = viewChild<ElementRef<HTMLInputElement>>('emailInput');

  ngAfterViewInit(): void {
    if (!this.account()) this.emailRef()?.nativeElement.focus();
  }

  protected lastAccess(a: RememberedAccount): string {
    return whenShort(a.lastAccessAt);
  }

  protected switchAccount(): void {
    this.prefs.forgetAccount();
    this.account.set(null);
    this.form.patchValue({ email: '', password: '' });
    queueMicrotask(() => this.emailRef()?.nativeElement.focus());
  }

  protected resetQuery(): Record<string, string> {
    const email = this.form.controls.email.value.trim();
    return email ? { email } : {};
  }

  protected async submit(): Promise<void> {
    if (this.loading()) return;
    this.errorMessage.set(null);
    if (this.totpRequired()) {
      this.form.controls.totp.addValidators(Validators.required);
      this.form.controls.totp.updateValueAndValidity();
    }
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.loading.set(true);
    const { email, password, totp } = this.form.getRawValue();
    const result = await this.auth.login({ email, password, totp: totp ? totp : undefined }, 'entregador');
    this.loading.set(false);

    if (result.ok) {
      const me = await this.auth.loadMe();
      if (!me || me.surface === 'none') {
        this.errorMessage.set('Sua conta ainda não tem acesso a nenhuma área. Fale com o suporte.');
        queueMicrotask(() => this.errorRef()?.nativeElement.focus());
        return;
      }
      if (this.remember()) {
        const profile = me.courier_id ? await this.svc.profile(me.courier_id) : null;
        const first = (profile?.full_name ?? email.split('@')[0]).trim().split(/\s+/)[0];
        this.prefs.rememberAccount(first, email);
      } else {
        this.prefs.forgetAccount();
      }
      void this.router.navigate([this.auth.surfaceHome(me.surface)]);
      return;
    }
    if (result.kind === 'totp_required') {
      this.totpRequired.set(true);
      queueMicrotask(() => this.totpRef()?.nativeElement.focus());
      return;
    }
    this.errorMessage.set(result.message ?? 'Não foi possível entrar agora. Tente de novo.');
    queueMicrotask(() => this.errorRef()?.nativeElement.focus());
  }
}
