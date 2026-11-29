import { Injectable, inject, signal } from '@angular/core';
import { EntregadorService } from '../entregador.service';
import { CourierLocationService } from '../courier-location.service';
import { EntregadorV4Service } from './v4.service';

const RESUME_KEY = 'jx-courier-pause-resume';

/**
 * "Pausar 15 min" (tela Rua e oferta sem resposta). O servidor guarda `paused_until`
 * e deixa o entregador offline; este serviço volta a ficar online quando a pausa acaba,
 * com o mesmo "até quando" que ele tinha escolhido. Se o app estiver fechado na hora,
 * a pausa vence e ele continua offline até abrir o app de novo (aí o shell retoma).
 */
@Injectable({ providedIn: 'root' })
export class CourierPauseService {
  private readonly v4 = inject(EntregadorV4Service);
  private readonly svc = inject(EntregadorService);
  private readonly location = inject(CourierLocationService);

  readonly pausedUntil = signal<Date | null>(null);
  /** Avisado quando volta a ficar online sozinho (a tela Rua atualiza o estado). */
  readonly resumedAt = signal<number>(0);
  private timer: ReturnType<typeof setTimeout> | null = null;

  async pause(courierId: number, onlineUntil: Date | null, minutes = 15): Promise<Date> {
    const res = await this.v4.pause(courierId, minutes);
    this.location.stop();
    try {
      localStorage.setItem(RESUME_KEY, JSON.stringify({ onlineUntil: onlineUntil?.toISOString() ?? null }));
    } catch {
      /* ignore */
    }
    const until = new Date(res.paused_until);
    this.schedule(courierId, until);
    return until;
  }

  /** Chamado pelo shell ao abrir o app, com o `paused_until` do perfil. */
  resumeIfNeeded(courierId: number, pausedUntil: string | null): void {
    if (!pausedUntil) {
      this.pausedUntil.set(null);
      return;
    }
    this.schedule(courierId, new Date(pausedUntil));
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pausedUntil.set(null);
    try {
      localStorage.removeItem(RESUME_KEY);
    } catch {
      /* ignore */
    }
  }

  private schedule(courierId: number, until: Date): void {
    if (this.timer) clearTimeout(this.timer);
    this.pausedUntil.set(until);
    const delay = Math.max(0, until.getTime() - Date.now());
    this.timer = setTimeout(() => void this.resume(courierId), delay);
  }

  private async resume(courierId: number): Promise<void> {
    this.timer = null;
    let onlineUntil: string | null = null;
    try {
      onlineUntil = JSON.parse(localStorage.getItem(RESUME_KEY) ?? '{}').onlineUntil ?? null;
    } catch {
      onlineUntil = null;
    }
    this.cancel();
    if (onlineUntil && new Date(onlineUntil).getTime() <= Date.now()) return; // o turno já acabou
    try {
      const res = await this.svc.setAvailability(courierId, true, onlineUntil ?? undefined);
      if (res.is_online) this.location.start(courierId);
      this.resumedAt.set(Date.now());
    } catch {
      /* sem rede: fica offline; a tela Rua mostra o estado real ao abrir */
    }
  }
}
