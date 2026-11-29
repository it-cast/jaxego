import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { DotsLoaderComponent } from '@jaxego/shared/components';
import { CourierProfile, EntregadorService } from './entregador.service';
import { CourierLocationService } from './courier-location.service';
import { CourierPrefsService } from './v4/prefs.service';
import { EntregadorV4Service, type ScoreV4 } from './v4/v4.service';

/**
 * Perfil (wireframe v4 E-Perfil): identidade, score por componente com "o que mexeu",
 * atalhos (documentos, Pix, avaliações, preços) e preferências do aparelho (modo sol,
 * aviso forte, falar o valor da oferta).
 */
@Component({
  selector: 'jx-entregador-perfil',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonContent, RouterLink, DotsLoaderComponent],
  template: `
    <ion-content>
      @if (loading()) {
        <jx-dots-loader />
      } @else {
        <div class="v4-screen">
          @if (profile(); as p) {
            <div class="v4-row">
              <span class="v4-pin v4-pin--brand jx-perfil__avatar" aria-hidden="true">{{ initial() }}</span>
              <span class="v4-col v4-col--tight v4-grow">
                <h1 class="v4-h1">{{ p.full_name }}</h1>
                <span class="v4-sm v4-muted">
                  {{ vehicleLabel(p.vehicle_type) }}@if (p.vehicle_plate) {, placa <span class="v4-mono">{{ p.vehicle_plate }}</span>}@if (since()) {, no Jaxegô desde {{ since() }}}
                </span>
              </span>
              <a class="v4-btn v4-btn--ghost" routerLink="/entregador/perfil/editar-dados">Editar</a>
            </div>
          }

          @if (score(); as s) {
            <div class="v4-card">
              <div class="v4-row">
                <span class="v4-col v4-col--tight v4-grow">
                  <span class="v4-sm v4-muted">Seu score, nível {{ s.level_label }}</span>
                  <span class="v4-big">{{ num(s.score) }}</span>
                </span>
                <span class="v4-col v4-col--tight v4-right">
                  <span class="v4-mono v4-title" [class.v4-gain]="s.week_delta > 0">{{ delta(s.week_delta) }} esta semana</span>
                  @if (s.next_level_label) {
                    <span class="v4-sm v4-muted">faltam {{ num(s.points_to_next) }} para {{ s.next_level_label }}</span>
                  }
                </span>
              </div>
              @for (c of s.components; track c.component) {
                <div class="v4-col v4-col--tight">
                  <div class="v4-row v4-sm">
                    <span>{{ c.label }}</span>
                    <span class="v4-spacer"></span>
                    <span class="v4-mono" [class.v4-gain]="c.week_delta > 0">{{ delta(c.week_delta) }}</span>
                    <span class="v4-mono">{{ Math.round(c.value) }}</span>
                  </div>
                  <div class="v4-bar" role="progressbar" [attr.aria-valuenow]="Math.round(c.value)" aria-valuemin="0" aria-valuemax="100" [attr.aria-label]="c.label">
                    <span [style.width.%]="c.value"></span>
                  </div>
                </div>
              }
              @if (s.changes_text) {
                <p class="v4-note v4-sm">O que mexeu: {{ s.changes_text }}</p>
              }
            </div>
          }

          <div class="v4-card v4-card--flush">
            <a class="v4-item" routerLink="/entregador/perfil/documentacao">
              <span class="v4-grow">Documentos e conta</span>
              <span class="v4-sm" [class.v4-muted]="!cnhNote()">{{ cnhNote() ?? 'ver' }}</span>
            </a>
            <a class="v4-item" routerLink="/entregador/ganhos/extrato">
              <span class="v4-grow">Chave Pix para saque</span>
              <span class="v4-sm v4-muted">{{ profile()?.has_bank_account ? 'cadastrada' : 'cadastrar' }}</span>
            </a>
            <a class="v4-item" routerLink="/entregador/perfil/avaliacoes">
              <span class="v4-grow">Avaliações recebidas</span>
              @if (score(); as s) {<span class="v4-sm v4-muted"><span class="v4-mono">{{ num(s.avg_stars) }}</span> em {{ s.total_ratings }}</span>}
            </a>
            <a class="v4-item" routerLink="/entregador/cobertura">
              <span class="v4-grow">Meus preços e zonas</span>
              <span class="v4-sm v4-muted">ver</span>
            </a>
            <div class="v4-item">
              <span class="v4-grow">Modo sol, contraste alto</span>
              <button type="button" class="v4-toggle" role="switch" [attr.aria-checked]="prefs.highContrast()" aria-label="Modo sol, contraste alto" (click)="prefs.set({ highContrast: !prefs.highContrast() })"></button>
            </div>
            <div class="v4-item">
              <span class="v4-grow">Avisar com som e vibração forte</span>
              <button type="button" class="v4-toggle" role="switch" [attr.aria-checked]="prefs.loudAlerts()" aria-label="Aviso forte nas ofertas" (click)="prefs.set({ loudAlerts: !prefs.loudAlerts() })"></button>
            </div>
            @if (canSpeak) {
              <div class="v4-item">
                <span class="v4-grow">Falar o valor da oferta em voz alta</span>
                <button type="button" class="v4-toggle" role="switch" [attr.aria-checked]="prefs.speakOffer()" aria-label="Falar o valor da oferta" (click)="prefs.set({ speakOffer: !prefs.speakOffer() })"></button>
              </div>
            }
          </div>

          <button type="button" class="v4-link" (click)="logout()">Sair da conta</button>
        </div>
      }
    </ion-content>
  `,
  styles: [`.jx-perfil__avatar { width: 56px; height: 56px; border-radius: 50%; font-size: var(--jx-text-xl); }`],
})
export class EntregadorPerfilPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly svc = inject(EntregadorService);
  private readonly v4 = inject(EntregadorV4Service);
  private readonly locationSvc = inject(CourierLocationService);
  private readonly router = inject(Router);
  protected readonly prefs = inject(CourierPrefsService);
  protected readonly Math = Math;
  protected readonly canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;

  protected readonly loading = signal(true);
  protected readonly profile = signal<CourierProfile | null>(null);
  protected readonly score = signal<ScoreV4 | null>(null);

  protected readonly initial = computed(() => (this.profile()?.full_name ?? '?').trim().charAt(0).toUpperCase());
  protected readonly since = computed(() => {
    const c = this.profile()?.created_at;
    return c ? new Date(c).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }) : null;
  });
  /** "CNH válida até 2029" ou "CNH vence em N dias". */
  protected readonly cnhNote = computed(() => {
    const exp = this.profile()?.documents.find((d) => d.kind === 'cnh')?.expires_at;
    if (!exp) return null;
    const days = Math.ceil((new Date(exp).getTime() - Date.now()) / 86_400_000);
    if (days < 0) return 'CNH vencida';
    if (days <= 60) return `CNH vence em ${days} dias`;
    return `CNH válida até ${new Date(exp).getFullYear()}`;
  });

  async ngOnInit(): Promise<void> {
    const id = this.auth.me()?.courier_id;
    if (!id) {
      this.loading.set(false);
      return;
    }
    const [profile, score] = await Promise.all([this.svc.profile(id), this.v4.score(id)]);
    this.profile.set(profile);
    this.score.set(score);
    this.loading.set(false);
  }

  protected num(v: number): string {
    return v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }

  protected delta(v: number): string {
    return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
  }

  protected vehicleLabel(v: string): string {
    return { moto: 'Moto', bicicleta: 'Bicicleta', carro: 'Carro', a_pe: 'A pé' }[v] ?? v;
  }

  protected async logout(): Promise<void> {
    this.locationSvc.stop();
    await this.auth.logout();
    void this.router.navigate(['/entrar']);
  }
}
