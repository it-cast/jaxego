import { Injectable, signal } from '@angular/core';

/**
 * Preferências do aparelho (layout v4). Ficam só neste celular, em localStorage:
 * modo sol (contraste alto), aviso forte nas ofertas, falar o valor da oferta,
 * conta lembrada no login e as ofertas perdidas do dia. Nada disso vai para o servidor.
 */

const KEY = 'jx-courier-prefs';
const ACCOUNT_KEY = 'jx-courier-last-account';
const MISSED_KEY = 'jx-courier-missed-offers';

interface Prefs {
  highContrast: boolean;
  loudAlerts: boolean;
  speakOffer: boolean;
}

export interface RememberedAccount {
  firstName: string;
  email: string;
  lastAccessAt: string;
}

export interface MissedOffer {
  at: string;
  store: string;
  neighborhood: string;
  valueCents: number | null;
  ttlS: number;
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* modo privado ou cota cheia: a preferência vale só nesta sessão */
  }
}

@Injectable({ providedIn: 'root' })
export class CourierPrefsService {
  private readonly prefs = signal<Prefs>(
    read<Prefs>(KEY, { highContrast: false, loudAlerts: true, speakOffer: false }),
  );

  readonly highContrast = () => this.prefs().highContrast;
  readonly loudAlerts = () => this.prefs().loudAlerts;
  readonly speakOffer = () => this.prefs().speakOffer;

  constructor() {
    this.applyContrast();
  }

  set(patch: Partial<Prefs>): void {
    this.prefs.update((p) => ({ ...p, ...patch }));
    write(KEY, this.prefs());
    this.applyContrast();
  }

  private applyContrast(): void {
    if (typeof document === 'undefined') return;
    if (this.prefs().highContrast) document.documentElement.setAttribute('data-contrast', 'high');
    else document.documentElement.removeAttribute('data-contrast');
  }

  // --- conta lembrada (tela Entrar: "Oi, Marcos. Último acesso: ontem, 20:10") ---
  rememberedAccount(): RememberedAccount | null {
    try {
      const raw = localStorage.getItem(ACCOUNT_KEY);
      return raw ? (JSON.parse(raw) as RememberedAccount) : null;
    } catch {
      return null;
    }
  }

  rememberAccount(firstName: string, email: string): void {
    write(ACCOUNT_KEY, { firstName, email, lastAccessAt: new Date().toISOString() });
  }

  forgetAccount(): void {
    try {
      localStorage.removeItem(ACCOUNT_KEY);
    } catch {
      /* ignore */
    }
  }

  // --- ofertas perdidas (tela "Uma oferta passou sem resposta") ---
  private missedToday(): MissedOffer[] {
    const today = new Date().toDateString();
    const all = read<{ list: MissedOffer[] }>(MISSED_KEY, { list: [] }).list;
    return all.filter((m) => new Date(m.at).toDateString() === today);
  }

  recordMissed(offer: MissedOffer): void {
    write(MISSED_KEY, { list: [...this.missedToday(), offer].slice(-20), streak: this.streak() + 1 });
  }

  /** Respondeu (aceitou ou recusou): zera a sequência de perdidas. */
  resetStreak(): void {
    write(MISSED_KEY, { list: this.missedToday(), streak: 0 });
  }

  streak(): number {
    return read<{ streak: number }>(MISSED_KEY, { streak: 0 }).streak ?? 0;
  }

  missedCountToday(): number {
    return this.missedToday().length;
  }

  lastMissed(): MissedOffer | null {
    const list = this.missedToday();
    return list.length ? list[list.length - 1] : null;
  }
}
