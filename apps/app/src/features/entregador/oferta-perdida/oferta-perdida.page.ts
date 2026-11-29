import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  inject,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { EntregadorService } from '../entregador.service';
import { CourierLocationService } from '../courier-location.service';
import { CourierPauseService } from '../v4/pause.service';
import { CourierPrefsService, type MissedOffer } from '../v4/prefs.service';
import { brl, hhmm } from '../v4/v4.service';

/** Ofertas seguidas sem resposta que deixam o entregador offline (wireframe v4). */
export const MISSED_STREAK_OFFLINE = 3;

/**
 * "Uma oferta passou sem resposta" (wireframe v4 E-SemResposta.html). Aparece quando a
 * oferta expira sem aceite nem recusa: explica o efeito, oferece continuar, pausar 15 min
 * ou ficar offline, e os ajustes de aviso (som forte, falar o valor). Na 3ª seguida, o
 * app fica offline sozinho para não perder mais.
 */
@Component({
  selector: 'jx-entregador-oferta-perdida',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonContent],
  template: `
    <ion-content>
      <div class="v4-screen">
        <h1 class="v4-h1">{{ autoOffline() ? 'Você ficou offline' : 'Uma oferta passou sem resposta' }}</h1>

        @if (missed(); as m) {
          <div class="v4-note">
            <div class="v4-row">
              <span class="v4-title v4-grow">{{ m.store }} para {{ m.neighborhood }}</span>
              @if (m.valueCents) {
                <span class="v4-mono v4-title v4-muted">{{ brl(m.valueCents) }}</span>
              }
            </div>
            <span class="v4-sm v4-muted">{{ hhmm(m.at) }}, você tinha {{ m.ttlS }} segundos. Ela seguiu para outro entregador.</span>
          </div>
        }

        <div class="v4-card">
          <span class="v4-title">O que isso muda</span>
          <span class="v4-sm">
            É a {{ count() }}ª oferta sem resposta hoje. Recusar não tira nada da sua nota; deixar o tempo
            acabar faz a corrida demorar mais para a loja.
          </span>
          @if (autoOffline()) {
            <span class="v4-sm">Foram {{ streakLimit }} seguidas, então deixamos você offline para não perder mais.</span>
          } @else {
            <span class="v4-sm v4-muted">Com {{ streakLimit }} seguidas, você fica offline sozinho para não perder mais.</span>
          }
        </div>

        <div class="v4-col">
          <span class="v4-label">O que você quer fazer agora</span>
          <button type="button" class="v4-btn v4-btn--primary v4-btn--xl" [disabled]="busy()" (click)="stayOnline()">
            {{ autoOffline() ? 'Voltar a ficar online' : 'Continuar online' }}
          </button>
          <button type="button" class="v4-btn v4-btn--xl" [disabled]="busy()" (click)="pause()">Pausar por 15 minutos</button>
          <button type="button" class="v4-btn v4-btn--ghost" [disabled]="busy()" (click)="goOffline()">Ficar offline</button>
        </div>

        <div class="v4-card v4-card--flush">
          <div class="v4-item">
            <span class="v4-grow">Som alto e vibração forte nas ofertas</span>
            <button type="button" class="v4-toggle" role="switch" [attr.aria-checked]="loud()" aria-label="Som alto e vibração forte" (click)="toggleLoud()"></button>
          </div>
          <div class="v4-item">
            <span class="v4-grow">Falar o valor da oferta em voz alta</span>
            <button
              type="button"
              class="v4-toggle"
              role="switch"
              [attr.aria-checked]="speak()"
              [disabled]="!speechAvailable"
              aria-label="Falar o valor da oferta"
              (click)="toggleSpeak()"
            ></button>
          </div>
        </div>
        @if (!speechAvailable) {
          <span class="v4-sm v4-muted">Este aparelho não tem leitura em voz alta.</span>
        }
        @if (error()) {
          <p class="v4-err" role="alert">{{ error() }}</p>
        }
        <span class="v4-spacer"></span>
        <span class="v4-sm v4-muted">Estava sem sinal? Confira a internet: o app só recebe ofertas com rede.</span>
      </div>
    </ion-content>
  `,
})
export class EntregadorOfertaPerdidaPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly svc = inject(EntregadorService);
  private readonly prefs = inject(CourierPrefsService);
  private readonly pauseSvc = inject(CourierPauseService);
  private readonly location = inject(CourierLocationService);
  private readonly router = inject(Router);

  protected readonly streakLimit = MISSED_STREAK_OFFLINE;
  protected readonly missed = signal<MissedOffer | null>(null);
  protected readonly count = signal(1);
  protected readonly autoOffline = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly loud = signal(this.prefs.loudAlerts());
  protected readonly speak = signal(this.prefs.speakOffer());
  protected readonly speechAvailable = typeof window !== 'undefined' && 'speechSynthesis' in window;
  protected readonly brl = brl;
  protected readonly hhmm = hhmm;
  private onlineUntil: string | null = null;

  async ngOnInit(): Promise<void> {
    this.missed.set(this.prefs.lastMissed());
    this.count.set(Math.max(1, this.prefs.missedCountToday()));
    await this.auth.loadMe();
    const id = this.auth.me()?.courier_id;
    if (!id) return;
    const profile = await this.svc.profile(id);
    this.onlineUntil = profile?.online_until ?? null;
    if (this.prefs.streak() >= MISSED_STREAK_OFFLINE && profile?.is_online) {
      try {
        await this.svc.setAvailability(id, false);
        this.location.stop();
        this.autoOffline.set(true);
      } catch {
        /* sem rede: segue online; a tela ainda oferece ficar offline */
      }
    }
  }

  protected async stayOnline(): Promise<void> {
    this.prefs.resetStreak();
    if (this.autoOffline()) {
      const id = this.auth.me()?.courier_id;
      if (!id) return;
      this.busy.set(true);
      try {
        const until = this.onlineUntil && new Date(this.onlineUntil) > new Date() ? this.onlineUntil : undefined;
        const res = await this.svc.setAvailability(id, true, until);
        if (res.is_online) this.location.start(id);
      } catch {
        this.error.set('Não deu para ficar online agora.');
        this.busy.set(false);
        return;
      }
      this.busy.set(false);
    }
    void this.router.navigate(['/entregador/inicio']);
  }

  protected async pause(): Promise<void> {
    const id = this.auth.me()?.courier_id;
    if (!id) return;
    this.busy.set(true);
    try {
      this.prefs.resetStreak();
      await this.pauseSvc.pause(id, this.onlineUntil ? new Date(this.onlineUntil) : null, 15);
      void this.router.navigate(['/entregador/inicio']);
    } catch {
      this.error.set('Não deu para pausar agora. Tente de novo.');
    } finally {
      this.busy.set(false);
    }
  }

  protected async goOffline(): Promise<void> {
    const id = this.auth.me()?.courier_id;
    if (!id) return;
    this.busy.set(true);
    try {
      this.prefs.resetStreak();
      this.pauseSvc.cancel();
      await this.svc.setAvailability(id, false);
      this.location.stop();
      void this.router.navigate(['/entregador/inicio']);
    } catch {
      this.error.set('Não deu para ficar offline agora.');
    } finally {
      this.busy.set(false);
    }
  }

  protected toggleLoud(): void {
    this.loud.update((v) => !v);
    this.prefs.set({ loudAlerts: this.loud() });
  }

  protected toggleSpeak(): void {
    this.speak.update((v) => !v);
    this.prefs.set({ speakOffer: this.speak() });
  }
}
