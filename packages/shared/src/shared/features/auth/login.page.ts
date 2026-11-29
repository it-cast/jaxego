import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  computed,
  signal,
  viewChild,
} from '@angular/core';
import {
  FormBuilder,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { FaIconComponent } from '@fortawesome/angular-fontawesome';
import { faEye, faEyeSlash, faEnvelope, faLock, faShieldHalved } from '@fortawesome/free-solid-svg-icons';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { LoginBrandPanelComponent } from './login-brand-panel.component';
import {
  ErrorStateComponent,
  LoadingSkeletonComponent,
} from '@jaxego/shared/state';

@Component({
  selector: 'jx-login',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    ErrorStateComponent,
    LoadingSkeletonComponent,
    FaIconComponent,
    LoginBrandPanelComponent,
  ],
  templateUrl: './login.page.html',
  styleUrl: './login.page.scss',
})
export class LoginPage implements AfterViewInit {
  private readonly fb = inject(FormBuilder);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly isApp = this.route.snapshot.data['surface'] === 'app';
  /** Perfil de login da rota — define o endpoint (/v1/auth/<perfil>/login). */
  protected readonly profile =
    (this.route.snapshot.data['profile'] as
      | 'entregador'
      | 'loja'
      | 'equipe'
      | 'admin'
      | 'plataforma'
      | undefined) ?? (this.isApp ? 'entregador' : 'loja');

  /** Identidade visual da tela por perfil (título/subtítulo do header). */
  protected readonly profileTitle = {
    entregador: 'Bem-vindo de volta!',
    loja: 'Bem-vindo de volta!',
    equipe: 'Painel da Equipe',
    admin: 'Admin da Cidade',
    plataforma: 'Admin da Plataforma',
  }[this.profile];

  /** Selo do perfil ao lado da marca. */
  protected readonly profileBadge = {
    entregador: 'Entregador',
    loja: 'Loja',
    equipe: 'Equipe',
    admin: 'Admin',
    plataforma: 'Plataforma',
  }[this.profile];

  protected readonly profileSubtitle = {
    entregador: 'Faça login para continuar',
    loja: 'Faça login para acessar sua loja',
    equipe: 'Acesso do responsável da equipe',
    admin: 'Acesso do administrador da cidade',
    plataforma: 'Acesso restrito · verificação em duas etapas',
  }[this.profile];

  /** Tela de "Esqueci minha senha" do perfil (o admin da plataforma usa TOTP: sem link). */
  protected readonly resetPath = {
    entregador: '/esqueci-senha',
    loja: '/esqueci-senha',
    equipe: '/equipe/esqueci-senha',
    admin: '/admin/esqueci-senha',
    plataforma: null,
  }[this.profile];

  /** Leva o e-mail já digitado para a tela de recuperação. */
  protected resetQuery(): Record<string, string> {
    const email = this.form.controls.email.value.trim();
    return email ? { email } : {};
  }

  private readonly REMEMBER_KEY = 'jx-remember-email';
  private readonly LAST_KEY = 'jx-last-access';

  /** E-mail digitado, para achar o último acesso guardado neste navegador. */
  private readonly emailDigitado = signal('');

  /** "ontem, 20:10" do último acesso deste navegador com o e-mail digitado (sem senha, sem token). */
  protected readonly ultimoAcesso = computed(() => {
    const email = this.emailDigitado().trim().toLowerCase();
    if (!email) return null;
    try {
      const mapa = JSON.parse(localStorage.getItem(this.LAST_KEY) ?? '{}') as Record<string, string>;
      const iso = mapa[email];
      if (!iso) return null;
      const d = new Date(iso);
      const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const dias = Math.round(
        (new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86_400_000,
      );
      if (dias === 0) return `hoje, ${hora}`;
      if (dias === 1) return `ontem, ${hora}`;
      return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}, ${hora}`;
    } catch {
      return null;
    }
  });

  private guardarAcesso(email: string): void {
    try {
      const mapa = JSON.parse(localStorage.getItem(this.LAST_KEY) ?? '{}') as Record<string, string>;
      mapa[email.trim().toLowerCase()] = new Date().toISOString();
      localStorage.setItem(this.LAST_KEY, JSON.stringify(mapa));
    } catch {
      /* armazenamento indisponível: o aviso só não aparece */
    }
  }

  protected readonly form = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required]],
    totp: [''],
    remember: [false],
  });

  protected readonly loading = signal(false);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly totpRequired = signal(false);
  protected readonly showPassword = signal(false);
  protected readonly faEye = faEye;
  protected readonly faEyeSlash = faEyeSlash;
  protected readonly faEnvelope = faEnvelope;
  protected readonly faLock = faLock;
  protected readonly faShield = faShieldHalved;

  private readonly errorRef =
    viewChild<ElementRef<HTMLElement>>('errorBlock');
  private readonly totpRef = viewChild<ElementRef<HTMLInputElement>>('totpInput');
  private readonly emailRef =
    viewChild<ElementRef<HTMLInputElement>>('emailInput');

  ngAfterViewInit(): void {
    const saved = localStorage.getItem(this.REMEMBER_KEY);
    if (saved) {
      this.form.controls.email.setValue(saved);
      this.form.controls.remember.setValue(true);
    }
    this.emailDigitado.set(this.form.controls.email.value);
    this.form.controls.email.valueChanges.subscribe((v) => this.emailDigitado.set(v));
    this.emailRef()?.nativeElement.focus();
  }

  protected togglePassword(): void {
    this.showPassword.update((v) => !v);
  }

  protected async submit(): Promise<void> {
    if (this.loading()) return; // no double submit
    this.errorMessage.set(null);

    // When TOTP is required, the code field becomes mandatory.
    if (this.totpRequired()) {
      this.form.controls.totp.addValidators(Validators.required);
      this.form.controls.totp.updateValueAndValidity();
    }

    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    this.loading.set(true);
    const { email, password, totp, remember } = this.form.getRawValue();
    if (remember) {
      localStorage.setItem(this.REMEMBER_KEY, email);
    } else {
      localStorage.removeItem(this.REMEMBER_KEY);
    }
    const result = await this.auth.login(
      {
        email,
        password,
        totp: totp ? totp : undefined,
      },
      this.profile
    );
    this.loading.set(false);

    if (result.ok) {
      this.guardarAcesso(email);
      // Roteamento por papel via /me (R0.4) — resolve TODAS as superfícies,
      // inclusive courier/merchant (que o claim `role` do JWT não distingue).
      const me = await this.auth.loadMe();
      if (!me || me.surface === 'none') {
        this.errorMessage.set(
          'Sua conta ainda não tem acesso a nenhuma área. Fale com o suporte.'
        );
        queueMicrotask(() => this.errorRef()?.nativeElement.focus());
        return;
      }
      if (me.surface === 'loja' && me.status === 'pending_payment') {
        void this.router.navigate(['/loja/aguardando-pagamento']);
        return;
      }
      void this.router.navigate([this.auth.surfaceHome(me.surface)]);
      return;
    }

    if (result.kind === 'totp_required') {
      this.totpRequired.set(true);
      // Reveal + focus the TOTP field after the view updates.
      queueMicrotask(() => this.totpRef()?.nativeElement.focus());
      this.errorMessage.set(null);
      return;
    }

    this.errorMessage.set(
      result.message ?? 'Não foi possível entrar agora. Tente de novo.'
    );
    // Move focus to the alert (error-ux-patterns / accessibility-pro).
    queueMicrotask(() => this.errorRef()?.nativeElement.focus());
  }
}
