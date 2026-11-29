import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { OfferService } from './offer.service';
import type { OfferOut, OfferResult } from './offer.models';
import { CourierPrefsService } from '../v4/prefs.service';
import { EntregadorV4Service, type OfferContext } from '../v4/v4.service';

/**
 * OfferMonitorService — singleton que controla o loop de polling de ofertas.
 * Vive acima das páginas individuais (injetado no EntregadorShellComponent)
 * para que o entregador receba a oferta em qualquer tela do app, não apenas
 * na tela de início.
 *
 * Fluxo: startMonitoring() → poll a cada 4s → offer() preenchido → shell
 * exibe o modal. Accept/decline resetam o estado e navegam quando necessário.
 */
@Injectable({ providedIn: 'root' })
export class OfferMonitorService {
  private readonly offerSvc = inject(OfferService);
  private readonly router = inject(Router);

  readonly offer = signal<OfferOut | null>(null);
  readonly offerResult = signal<OfferResult | null>(null);
  readonly processing = signal(false);
  /** v4: distância até a coleta, valor por km e "encaixa na sua rota" da oferta aberta. */
  readonly context = signal<OfferContext | null>(null);

  private readonly prefs = inject(CourierPrefsService);
  private readonly v4 = inject(EntregadorV4Service);
  private readonly auth = inject(AuthService);

  private pollHandle: ReturnType<typeof setInterval> | null = null;
  private readonly sound = new Audio('notificacao.mp3');

  startMonitoring(): void {
    if (this.pollHandle !== null) return; // já está rodando
    this.pollHandle = setInterval(() => void this.poll(), 4000);
  }

  stopMonitoring(): void {
    if (this.pollHandle !== null) {
      clearInterval(this.pollHandle);
      this.pollHandle = null;
    }
    this.offer.set(null);
    this.offerResult.set(null);
    this.processing.set(false);
  }

  private async poll(): Promise<void> {
    if (this.processing()) return;
    try {
      const next = await this.offerSvc.active();
      if (next && !this.offer()) {
        // Nova oferta chegou — toca som e garante resultado limpo.
        this.offerResult.set(null);
        this.context.set(null);
        this.alert(next);
        void this.loadContext(next.delivery_id);
      }
      if (!next && this.offer() && !this.processing() && this.offerResult() === null) {
        // Oferta sumiu sem resposta → expirou no servidor (v4: tela "passou sem resposta").
        const lost = this.offer()!;
        this.offer.set(null);
        this.offerResult.set(null);
        this.context.set(null);
        this.prefs.recordMissed({
          at: new Date().toISOString(),
          store: lost.loja_nome,
          neighborhood: lost.dropoff_neighborhood,
          valueCents: lost.value_cents,
          ttlS: lost.ttl_total_s,
        });
        void this.router.navigate(['/entregador/oferta-perdida']);
      }
      if (next) this.offer.set(next);
    } catch {
      // 401 é relançado pelo OfferService; interceptor renova o token.
    }
  }

  private alert(offer: OfferOut): void {
    const loud = this.prefs.loudAlerts();
    this.sound.volume = loud ? 1 : 0.5;
    this.sound.play().catch(() => undefined);
    if (loud) navigator.vibrate?.([400, 150, 400, 150, 400]);
    if (this.prefs.speakOffer()) speakOffer(offer);
  }

  private async loadContext(deliveryId: number): Promise<void> {
    const id = this.auth.me()?.courier_id;
    if (!id) return;
    const ctx = await this.v4.offerContext(id, deliveryId);
    if (this.offer()?.delivery_id === deliveryId) this.context.set(ctx);
  }

  async accept(deliveryId: number): Promise<void> {
    this.prefs.resetStreak();
    this.processing.set(true);
    const result = await this.offerSvc.accept(deliveryId);
    this.processing.set(false);
    if (result === 'won') {
      this.offer.set(null);
      this.offerResult.set(null);
      void this.router.navigate(['/entregador/entrega-ativa']);
      return;
    }
    this.offerResult.set(result);
    setTimeout(() => {
      this.offer.set(null);
      this.offerResult.set(null);
    }, result === 'lost' ? 5000 : 2000);
  }

  async decline(deliveryId: number): Promise<void> {
    this.prefs.resetStreak();
    await this.offerSvc.decline(deliveryId);
    this.offer.set(null);
    this.offerResult.set(null);
  }
}

/** Fala "Nova corrida, 8 reais, para Cidade Nova" (Web Speech API, se o aparelho tiver). */
export function speakOffer(offer: OfferOut): void {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return;
  const cents = offer.value_cents ?? 0;
  const reais = Math.floor(cents / 100);
  const centavos = cents % 100;
  const valor = centavos ? `${reais} reais e ${centavos} centavos` : `${reais} reais`;
  const u = new SpeechSynthesisUtterance(`Nova corrida, ${valor}, para ${offer.dropoff_neighborhood}.`);
  u.lang = 'pt-BR';
  u.rate = 1;
  synth.cancel();
  synth.speak(u);
}
