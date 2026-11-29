import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  HostListener,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormBuilder,
  FormsModule,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { debounceTime, firstValueFrom, interval, merge } from 'rxjs';
import { FieldComponent } from '@jaxego/shared/components/field/field.component';
import { UpgradeModalComponent } from '@jaxego/shared/components/upgrade-modal/upgrade-modal.component';
import { ErrorStateComponent } from '@jaxego/shared/state';
import { FaIconComponent } from '@fortawesome/angular-fontawesome';
import { faBoxOpen, faCamera, faXmark } from '@fortawesome/free-solid-svg-icons';
import {
  isCepComplete,
  isPhoneComplete,
  maskCep,
  maskPhone,
  phoneToE164,
} from '@jaxego/shared/util/br-format';
import { maskBrl, parseBrl } from '@jaxego/shared/util/money';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { DeliveryService } from './delivery.service';
import { CreateDeliveryRequest, DeliveryProofMethod } from '@jaxego/shared/models/delivery.models';
import { BalcaoMapComponent, type BalcaoPin } from '../balcao/balcao-map.component';
import { FavoritosService } from '../favoritos/favoritos.service';
import type { DeliveryDetailV4 } from './delivery-v4.models';

/** POST /v1/merchants/me/rota — destino geocodificado e rota a partir da loja. */
interface Rota {
  store_lat: number | null;
  store_lng: number | null;
  dropoff_lat: number | null;
  dropoff_lng: number | null;
  distance_m: number | null;
  duration_s: number | null;
}

/** Modo da chamada (layout v4): agora, agendada ou várias paradas em sequência. */
type ModoChamada = 'agora' | 'agendar' | 'paradas';
type ComoDespachar = 'cascata' | 'escolher';
const PACOTE_QUERY: Record<string, string> = { P: 'Pequeno', M: 'Médio', G: 'Grande' };

interface NeighborhoodOption {
  id: number;
  name: string;
}

interface CourierOnline {
  id: number;
  full_name: string;
  avg_stars: number;
  price_cents: number | null;
}

interface TeamOnline {
  id: number;
  name: string;
  preco_minimo_cents: number | null;
  couriers: CourierOnline[];
}

interface TeamsForAddressResponse {
  zona_id: number | null;
  zona_name: string | null;
  teams: TeamOnline[];
  plan_taxa_pix_cents: number;
  plan_taxa_servico_cents: number;
}

interface PixStatusResponse {
  paid: boolean;
  state: string;
  qr_code: string | null;
  qr_code_base64: string | null;
}

/**
 * Tela 12 — new delivery form (F-03 / UI-SPEC §2). 2-step wizard:
 * Step 1: fill all delivery data (address, recipient, items, options).
 * Step 2: select team(s) filtered to the zone resolved from the address.
 * Zone resolution geocodes the dropoff address and does point-in-polygon
 * matching — couriers with ativo=False for that zone are excluded.
 */
@Component({
  selector: 'jx-nova-entrega',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    ReactiveFormsModule,
    RouterLink,
    BalcaoMapComponent,
    FieldComponent,
    UpgradeModalComponent,
    ErrorStateComponent,
    FaIconComponent,
  ],
  templateUrl: './nova-entrega.page.html',
  styleUrl: './nova-entrega.page.scss',
})
export class NovaEntregaPage {
  private readonly fb = inject(FormBuilder);
  private readonly service = inject(DeliveryService);
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly favoritos = inject(FavoritosService);

  // ── Layout v4 (Chamar entregador) ─────────────────────────────────────────
  protected readonly modo = signal<ModoChamada>('agora');
  protected readonly comoDespachar = signal<ComoDespachar>('cascata');
  /** Já perguntamos ao backend quem atende este endereço. */
  protected readonly teamsResolved = signal(false);
  protected readonly rota = signal<Rota | null>(null);
  protected readonly favoriteIds = signal<Set<number>>(new Set());
  protected readonly medidasExatas = signal(false);
  protected readonly maisDetalhes = signal(false);
  /** Várias paradas: entregas já criadas nesta sequência. */
  protected readonly paradasCriadas = signal<number[]>([]);
  protected readonly aviso = signal<string | null>(null);
  protected readonly menuCertoAviso = signal(false);
  protected readonly repetindo = signal(false);

  protected readonly pins = computed<BalcaoPin[]>(() => {
    const r = this.rota();
    const out: BalcaoPin[] = [];
    if (r?.store_lat != null && r.store_lng != null) {
      out.push({ lat: r.store_lat, lng: r.store_lng, label: 'A  Loja', kind: 'store' });
    }
    if (r?.dropoff_lat != null && r.dropoff_lng != null) {
      const nome = (this.recipientName() || 'Destino').split(' ')[0];
      out.push({ lat: r.dropoff_lat, lng: r.dropoff_lng, label: `B  ${nome}`, kind: 'destination' });
    }
    return out;
  });
  private readonly recipientName = signal('');

  protected readonly rotaTexto = computed(() => {
    const r = this.rota();
    if (!r?.distance_m) return null;
    const km = (r.distance_m / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
    const min = r.duration_s ? Math.max(1, Math.round(r.duration_s / 60)) : null;
    return { km: `${km} km`, tempo: min ? `cerca de ${min} min de moto` : '' };
  });

  /** Entregadores online das equipes elegíveis, do mais barato ao mais caro. */
  protected readonly quemAtende = computed(() => {
    const out: { id: number; nome: string; equipe: string; teamId: number; stars: number; price: number | null; favorito: boolean }[] = [];
    const fav = this.favoriteIds();
    for (const t of this.teamsOnline()) {
      for (const c of t.couriers) {
        out.push({
          id: c.id,
          nome: c.full_name.split(' ')[0],
          equipe: t.name,
          teamId: t.id,
          stars: c.avg_stars,
          price: c.price_cents ?? t.preco_minimo_cents,
          favorito: fav.has(c.id),
        });
      }
    }
    return out.sort((a, b) => Number(b.favorito) - Number(a.favorito) || (a.price ?? 1e9) - (b.price ?? 1e9));
  });

  /** Mediana dos preços de quem atende nas equipes escolhidas (frete estimado). */
  protected readonly medianaCents = computed(() => {
    const sel = this.selectedTeamIds();
    const precos = this.quemAtende()
      .filter((c) => sel.has(c.teamId) && c.price != null)
      .map((c) => c.price as number)
      .sort((a, b) => a - b);
    if (!precos.length) return null;
    const m = Math.floor(precos.length / 2);
    return precos.length % 2 ? precos[m] : Math.round((precos[m - 1] + precos[m]) / 2);
  });

  protected readonly form = this.fb.group({
    pickup_address: ['', [Validators.required, Validators.minLength(3)]],
    dropoff_address: ['', [Validators.required, Validators.minLength(3)]],
    dropoff_number: [''],
    dropoff_complement: [''],
    dropoff_reference: [''],
    cep: [''],
    dropoff_neighborhood_id: [null as number | null, [Validators.required]],
    recipient_name: ['', [Validators.required, Validators.minLength(2)]],
    recipient_phone: ['', [Validators.required]],
    items_description: ['', [Validators.required]],
    items_quantity: ['1'],
    declared_value: [''],
    weight_kg: [''],
    length_cm: [''],
    width_cm: [''],
    height_cm: [''],
    reference_number: [''],
    notes: [''],
    proof_method: ['photo'],
    payment_method: ['direct'],
    receipt_method: ['dinheiro'],
  });

  protected readonly packageSizes = [
    {
      nome: 'Pequeno',
      descricao: 'Medicamentos, cosméticos, acessórios, documentos, lanches.',
      comprimentoCm: 20, larguraCm: 15, alturaCm: 10, pesoMaximoKg: 1,
    },
    {
      nome: 'Médio',
      descricao: 'Roupas, calçados, refeições, eletrônicos compactos.',
      comprimentoCm: 30, larguraCm: 25, alturaCm: 20, pesoMaximoKg: 3,
    },
    {
      nome: 'Grande',
      descricao: 'Caixas de bebidas, brinquedos, compras de mercado pequenas.',
      comprimentoCm: 40, larguraCm: 35, alturaCm: 30, pesoMaximoKg: 8,
    },
    {
      nome: 'Extra Grande',
      descricao: 'Compras de supermercado, galões, eletroportáteis, estoque.',
      comprimentoCm: 50, larguraCm: 40, alturaCm: 40, pesoMaximoKg: 15,
    },
  ];
  protected readonly selectedPackage = signal<string>('Pequeno');

  protected selectPackage(pkg: typeof this.packageSizes[number]): void {
    this.selectedPackage.set(pkg.nome);
    this.form.patchValue({
      weight_kg: String(pkg.pesoMaximoKg),
      length_cm: String(pkg.comprimentoCm),
      width_cm: String(pkg.larguraCm),
      height_cm: String(pkg.alturaCm),
    });
  }

  protected readonly neighborhoods = signal<NeighborhoodOption[]>([]);
  protected readonly submitting = signal(false);
  protected readonly submitError = signal<string | null>(null);

  // ── Wizard state ──────────────────────────────────────────────────────────
  protected readonly step = signal<1 | 2>(1);
  protected readonly resolving = signal(false);
  protected readonly resolveError = signal<string | null>(null);
  protected readonly zonaId = signal<number | null>(null);
  protected readonly zonaNome = signal<string | null>(null);

  // Teams shown in step 2 (filtered by zone).
  protected readonly teamsOnline = signal<TeamOnline[]>([]);
  protected readonly openTeamId = signal<number | null>(null);
  protected readonly selectedTeamIds = signal<Set<number>>(new Set());
  protected readonly planTaxaPixCents = signal(0);
  protected readonly planTaxaServicoCents = signal(0);

  // E1 (out of area) and E4 (plan limit) state.
  protected readonly outOfArea = signal(false);
  protected readonly showUpgrade = signal(false);
  protected readonly upgradePlanName = signal<string>('');
  protected readonly upgradePlanLimit = signal<number>(0);
  protected readonly upgradePlanUsed = signal<number>(0);

  protected readonly paymentMethod = signal<'direct' | 'pix' | 'card'>('direct');
  protected readonly iconBox = faBoxOpen;
  protected readonly iconCamera = faCamera;
  protected readonly iconXmark = faXmark;
  protected readonly imagePreview = signal<string | null>(null);
  protected readonly lightboxUrl = signal<string | null>(null);
  protected readonly submitLabel = signal('Pagar e chamar entregador');
  protected imageFile: File | null = null;
  protected readonly proofMethod = signal<string>('photo');
  protected readonly receiptMethod = signal<string>('dinheiro');
  protected readonly deliveryRefused = signal(false);
  protected readonly deliveryMode = signal<'immediate' | 'scheduled'>('immediate');
  protected readonly scheduledAt = signal<string>('');
  protected readonly scheduledAtError = signal<string | null>(null);
  private cardBlob: string | null = null;

  // ── PIX delivery payment flow ─────────────────────────────────────────────
  protected readonly showPixConfirm = signal(false);
  protected readonly showPixScreen = signal(false);
  protected readonly pixDeliveryId = signal<number | null>(null);
  protected readonly pixQrCode = signal<string | null>(null);
  protected readonly pixQrCodeBase64 = signal<string | null>(null);
  protected readonly pixCopied = signal(false);
  protected readonly pixPollError = signal<string | null>(null);
  private pixPollTimer: ReturnType<typeof setInterval> | null = null;

  protected readonly maxPriceCents = computed(() => {
    const selected = this.selectedTeamIds();
    const teams = this.teamsOnline();
    let max = 0;
    for (const team of teams) {
      if (!selected.has(team.id)) continue;
      for (const c of team.couriers) {
        const price = c.price_cents ?? team.preco_minimo_cents ?? 0;
        if (price > max) max = price;
      }
    }
    return max;
  });

  protected readonly totalPixCents = computed(
    () => this.maxPriceCents() + this.planTaxaPixCents() + this.planTaxaServicoCents()
  );

  // ── Saldo/crédito da loja (opt-in — a loja escolhe se e quanto usar) ───────
  protected readonly availableCreditCents = signal(0);
  protected readonly creditToUseCents = signal(0);
  protected readonly creditInput = signal('');

  /** Teto do que dá pra usar: nunca mais que o saldo, nem mais que o total. */
  protected readonly maxCreditUsableCents = computed(() =>
    Math.max(0, Math.min(this.availableCreditCents(), this.totalPixCents()))
  );

  /** Reclampado sempre que lido — protege contra saldo/total mudarem depois
   * do valor já digitado (ex.: loja troca de equipe selecionada). */
  protected readonly effectiveCreditCents = computed(() =>
    Math.max(0, Math.min(this.creditToUseCents(), this.maxCreditUsableCents()))
  );

  /** O que efetivamente vai ser cobrado no PIX, após o desconto escolhido. */
  protected readonly finalTotalCents = computed(() =>
    Math.max(0, this.totalPixCents() - this.effectiveCreditCents())
  );

  /** Guarda o valor digitado sem clampar aqui — `maxCreditUsableCents()` pode
   * ainda estar 0 (saldo não carregou) no momento da digitação, o que travaria
   * o campo em 0 mesmo com saldo disponível. `effectiveCreditCents` já
   * reclampa contra o teto atual sempre que lido (totais, payload de envio). */
  protected onCreditInput(raw: string): void {
    const masked = maskBrl(raw);
    this.creditInput.set(masked);
    this.creditToUseCents.set(Math.max(0, Math.round(parseBrl(masked) * 100)));
  }

  protected useMaxCredit(): void {
    const max = this.maxCreditUsableCents();
    this.creditToUseCents.set(max);
    this.creditInput.set(max > 0 ? this.formatBrl(max) : '');
  }

  protected clearCredit(): void {
    this.creditToUseCents.set(0);
    this.creditInput.set('');
  }

  private async loadCreditBalance(): Promise<void> {
    try {
      const res = await firstValueFrom(
        this.http.get<{ balance_cents: number }>('/v1/merchants/credit-balance')
      );
      this.availableCreditCents.set(Math.max(0, res.balance_cents));
    } catch {
      this.availableCreditCents.set(0);
    }
  }

  protected readonly allTeamsEmpty = computed(() =>
    this.teamsOnline().length === 0 ||
    this.teamsOnline().every(t => t.couriers.length === 0)
  );

  protected formatBrl(cents: number): string {
    return (cents / 100).toFixed(2).replace('.', ',');
  }

  constructor() {
    const destroyRef = inject(DestroyRef);
    void this.loadNeighborhoods();
    // Refresh team list every minute while on step 2.
    interval(60_000).pipe(takeUntilDestroyed(destroyRef)).subscribe(() => {
      if (this.teamsResolved()) void this.refreshTeams();
    });
    const me = this.auth.me();
    const parts = [me?.address, me?.address_number, me?.address_neighborhood].filter(Boolean);
    const pickup = parts.length ? parts.join(', ') : me?.trade_name;
    if (pickup) {
      this.form.controls.pickup_address.setValue(pickup);
    }
    this.selectPackage(this.packageSizes[0]);
    void this.loadFavorites();
    this.form.controls.recipient_name.valueChanges.subscribe((v) => this.recipientName.set(v ?? ''));
    // Layout v4: uma tela só. Quando endereço e bairro estão preenchidos, já
    // perguntamos quem atende e medimos a rota (sem botão "avançar").
    const c = this.form.controls;
    merge(c.dropoff_address.valueChanges, c.dropoff_number.valueChanges, c.dropoff_neighborhood_id.valueChanges, c.cep.valueChanges)
      .pipe(debounceTime(700), takeUntilDestroyed(destroyRef))
      .subscribe(() => void this.resolveDestino());
    this.applyQueryParams();
    this.form.controls.cep.valueChanges.subscribe((v) => {
      const masked = maskCep(v ?? '');
      if (masked !== v) this.form.controls.cep.setValue(masked, { emitEvent: false });
      if (isCepComplete(masked)) this.outOfArea.set(false);
    });
    this.form.controls.recipient_phone.valueChanges.subscribe((v) => {
      const masked = maskPhone(v ?? '');
      if (masked !== v) this.form.controls.recipient_phone.setValue(masked, { emitEvent: false });
    });
    this.form.controls.declared_value.valueChanges.subscribe((v) => {
      const masked = maskBrl(v ?? '');
      if (masked !== v) this.form.controls.declared_value.setValue(masked, { emitEvent: false });
    });
    this.form.controls.payment_method.valueChanges.subscribe((v) => {
      this.paymentMethod.set((v as 'direct' | 'pix' | 'card') ?? 'direct');
      this.deliveryRefused.set(false);
      if (v !== 'card') this.cardBlob = null;
    });
    this.form.controls.proof_method.valueChanges.subscribe((v) => {
      this.proofMethod.set(v ?? 'photo');
      const ref = this.form.controls.reference_number;
      if (v === 'photo_reference') {
        ref.setValidators([Validators.required]);
      } else {
        ref.clearValidators();
      }
      ref.updateValueAndValidity();
    });
    this.form.controls.receipt_method.valueChanges.subscribe((v) => {
      this.receiptMethod.set(v ?? 'dinheiro');
    });
  }

  // ── Step 1 validation ─────────────────────────────────────────────────────

  protected step1Valid(): boolean {
    const c = this.form.controls;
    if (c.pickup_address.invalid) return false;
    if (c.dropoff_address.invalid) return false;
    if (!c.dropoff_neighborhood_id.value) return false;
    if (c.recipient_name.invalid) return false;
    if (!c.recipient_phone.value || !isPhoneComplete(c.recipient_phone.value)) return false;
    if (c.items_description.invalid) return false;
    return true;
  }

  protected async advanceToStep2(): Promise<void> {
    if (!this.step1Valid()) {
      this.form.controls.pickup_address.markAsTouched();
      this.form.controls.dropoff_address.markAsTouched();
      this.form.controls.dropoff_neighborhood_id.markAsTouched();
      this.form.controls.recipient_name.markAsTouched();
      this.form.controls.recipient_phone.markAsTouched();
      this.form.controls.items_description.markAsTouched();
      return;
    }

    this.resolving.set(true);
    this.resolveError.set(null);
    this.selectedTeamIds.set(new Set());

    const v = this.form.getRawValue();
    try {
      const res = await firstValueFrom(
        this.http.post<TeamsForAddressResponse>('/v1/deliveries/teams-for-address', {
          dropoff_address: v.dropoff_address,
          dropoff_number: v.dropoff_number || null,
          dropoff_neighborhood_id: v.dropoff_neighborhood_id,
          cep: v.cep || null,
        })
      );
      this.zonaId.set(res.zona_id);
      this.zonaNome.set(res.zona_name);
      this.teamsOnline.set(res.teams);
      this.planTaxaPixCents.set(res.plan_taxa_pix_cents ?? 0);
      this.planTaxaServicoCents.set(res.plan_taxa_servico_cents ?? 0);
      this.creditToUseCents.set(0);
      this.creditInput.set('');
      void this.loadCreditBalance();
      this.teamsResolved.set(true);
      this.aplicarComoDespachar();
    } catch {
      this.resolveError.set('Não foi possível verificar a cobertura do endereço. Tente de novo.');
    } finally {
      this.resolving.set(false);
    }
  }

  private async refreshTeams(): Promise<void> {
    const v = this.form.getRawValue();
    try {
      const res = await firstValueFrom(
        this.http.post<TeamsForAddressResponse>('/v1/deliveries/teams-for-address', {
          dropoff_address: v.dropoff_address,
          dropoff_number: v.dropoff_number || null,
          dropoff_neighborhood_id: v.dropoff_neighborhood_id,
          cep: v.cep || null,
        })
      );
      this.teamsOnline.set(res.teams);
    } catch { /* keep current list */ }
  }

  protected backToStep1(): void {
    this.step.set(1);
    this.resolveError.set(null);
  }

  // ── Teams ─────────────────────────────────────────────────────────────────

  protected toggleTeam(teamId: number | null): void {
    this.openTeamId.set(this.openTeamId() === teamId ? null : teamId);
  }

  protected toggleTeamSelection(teamId: number): void {
    const current = new Set(this.selectedTeamIds());
    if (current.has(teamId)) current.delete(teamId); else current.add(teamId);
    this.selectedTeamIds.set(current);
  }

  protected isTeamSelected(teamId: number): boolean {
    return this.selectedTeamIds().has(teamId);
  }

  protected get selectedNeighborhoodName(): string {
    const id = this.form.controls.dropoff_neighborhood_id.value;
    return this.neighborhoods().find(n => n.id === id)?.name ?? '';
  }

  // ── Image ─────────────────────────────────────────────────────────────────

  protected onDeliveryCardEncrypted(blob: string): void {
    this.cardBlob = blob;
    void this.submit();
  }

  protected retryPayment(): void { this.deliveryRefused.set(false); }

  protected switchToDirect(): void {
    this.deliveryRefused.set(false);
    this.cardBlob = null;
    this.form.controls.payment_method.setValue('direct');
  }

  protected onImageSelect(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    this.imageFile = file;
    this.imagePreview.set(URL.createObjectURL(file));
  }

  protected removeImage(): void {
    if (this.imagePreview()) URL.revokeObjectURL(this.imagePreview()!);
    this.imageFile = null;
    this.imagePreview.set(null);
  }

  private async uploadImage(deliveryId: number): Promise<void> {
    if (!this.imageFile) return;
    try {
      const presign = await firstValueFrom(
        this.http.post<{ presigned_url: string; method: string; headers: Record<string, string> }>(
          `/v1/deliveries/${deliveryId}/image/presign`,
          { content_type: this.imageFile.type || 'image/jpeg' }
        )
      );
      await fetch(presign.presigned_url, { method: presign.method, headers: presign.headers, body: this.imageFile });
    } catch { /* non-blocking */ }
  }

  // ── Neighborhoods ─────────────────────────────────────────────────────────

  private async loadNeighborhoods(): Promise<void> {
    try {
      const res = await firstValueFrom(this.http.get<NeighborhoodOption[]>('/v1/neighborhoods/catalog'));
      this.neighborhoods.set(res as NeighborhoodOption[]);
    } catch {
      this.neighborhoods.set([]);
    }
  }

  // ── Validation helpers ────────────────────────────────────────────────────

  protected phoneError(): string | null {
    const c = this.form.controls.recipient_phone;
    if (!c.touched) return null;
    if (!c.value) return 'Telefone obrigatório.';
    if (!isPhoneComplete(c.value)) return 'Telefone incompleto. Use (DD) 9XXXX-XXXX.';
    return null;
  }

  protected fieldError(name: keyof typeof this.form.controls, msg: string): string | null {
    const c = this.form.controls[name];
    return c.touched && c.invalid ? msg : null;
  }

  protected neighborhoodError(): string | null {
    const c = this.form.controls.dropoff_neighborhood_id;
    return c.touched && !c.value ? 'Selecione o bairro de entrega.' : null;
  }

  protected get scheduledAtMin(): string {
    const d = new Date(Date.now() + 1 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  protected setDeliveryMode(mode: 'immediate' | 'scheduled'): void {
    this.deliveryMode.set(mode);
    this.scheduledAtError.set(null);
    if (mode === 'immediate') this.scheduledAt.set('');
    this.submitLabel.set(mode === 'scheduled' ? 'Agendar entrega' : 'Pagar e chamar entregador');
  }

  protected canSubmit(): boolean {
    if (!this.teamsResolved()) return false;
    if (!this.form.valid || this.outOfArea() || this.submitting() || this.selectedTeamIds().size === 0) return false;
    if (this.deliveryMode() === 'scheduled' && !this.scheduledAt()) return false;
    return true;
  }

  // ── Submit ────────────────────────────────────────────────────────────────

  protected async submit(): Promise<void> {
    if (!this.step1Valid()) {
      void this.advanceToStep2(); // marca os campos obrigatórios que faltam
      return;
    }
    if (!this.canSubmit()) {
      this.form.markAllAsTouched();
      return;
    }
    if (this.deliveryMode() === 'scheduled') {
      const picked = this.scheduledAt();
      if (!picked) { this.scheduledAtError.set('Selecione a data e o horário de agendamento.'); return; }
      if (new Date(picked).getTime() < Date.now() + 60_000) {
        this.scheduledAtError.set('O horário deve ser pelo menos 1 minuto no futuro.'); return;
      }
      this.scheduledAtError.set(null);
      // Scheduled → direct submit (no PIX).
      await this.doSubmit(false);
      return;
    }
    // Immediate → open PIX confirmation modal.
    this.showPixConfirm.set(true);
  }

  protected cancelPixConfirm(): void {
    this.showPixConfirm.set(false);
  }

  protected async confirmPix(): Promise<void> {
    this.showPixConfirm.set(false);
    await this.doSubmit(true);
  }

  private async doSubmit(platformPix: boolean): Promise<void> {
    this.submitting.set(true);
    this.submitLabel.set('Salvando os dados...');
    this.submitError.set(null);
    this.deliveryRefused.set(false);

    const v = this.form.getRawValue();
    const declared = v.declared_value ? Math.round(parseBrl(v.declared_value) * 100) : null;
    const toInt = (s: string | null | undefined): number | null => {
      const n = s ? parseInt(s.replace(',', '.'), 10) : NaN;
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    const weightKg = v.weight_kg ? parseFloat(v.weight_kg.replace(',', '.')) : NaN;
    const req: CreateDeliveryRequest = {
      pickup_address: v.pickup_address!,
      dropoff_neighborhood_id: v.dropoff_neighborhood_id!,
      dropoff_address: v.dropoff_address!,
      dropoff_number: v.dropoff_number || null,
      dropoff_complement: v.dropoff_complement || null,
      dropoff_reference: v.dropoff_reference || null,
      cep: v.cep || null,
      distance_m: this.rota()?.distance_m ?? null,
      recipient_name: v.recipient_name!,
      recipient_phone_e164: phoneToE164(v.recipient_phone!),
      items_description: v.items_description || null,
      items_quantity: Math.max(parseInt(v.items_quantity || '1', 10) || 1, 1),
      declared_value_cents: declared,
      weight_g: Number.isFinite(weightKg) && weightKg > 0 ? Math.round(weightKg * 1000) : null,
      length_cm: toInt(v.length_cm),
      width_cm: toInt(v.width_cm),
      height_cm: toInt(v.height_cm),
      reference_number: v.reference_number || null,
      notes: v.notes || null,
      team_ids: [...this.selectedTeamIds()],
      proof_method: this.proofMethod() as DeliveryProofMethod,
      payment_method: 'direct',
      receipt_method: this.receiptMethod(),
      scheduled_at: this.deliveryMode() === 'scheduled' && this.scheduledAt()
        ? new Date(this.scheduledAt()).toISOString()
        : null,
      platform_pix: platformPix || undefined,
      pix_amount_cents: platformPix ? this.totalPixCents() : undefined,
      pix_courier_price_cents: platformPix ? this.maxPriceCents() : undefined,
      credit_applied_cents: platformPix ? this.effectiveCreditCents() : undefined,
    };

    const result = await this.service.create(req);

    if (result.ok) {
      if (this.imageFile) {
        this.submitLabel.set('Enviando imagem...');
        await this.uploadImage(result.data.delivery_id);
      }
      this.submitting.set(false);

      if (this.modo() === 'paradas' && !platformPix) {
        this.proximaParada(result.data.delivery_id);
        return;
      }
      // PIX delivery: navigate directly to detail page (QR code shown there).
      if (platformPix) {
        void this.router.navigate(['/loja/entregas', result.data.delivery_id]);
        return;
      }

      this.submitLabel.set(this.deliveryMode() === 'scheduled' ? 'Agendar entrega' : 'Pagar e chamar entregador');
      void this.router.navigate(['/loja/entregas', result.data.delivery_id]);
      return;
    }
    this.submitting.set(false);
    this.submitLabel.set(this.deliveryMode() === 'scheduled' ? 'Agendar entrega' : 'Pagar e chamar entregador');

    if (result.planLimit) { this.openUpgrade(result); return; }
    if (result.code === 'dropoff_out_of_area') { this.outOfArea.set(true); return; }
    this.submitError.set(result.message ?? 'Não foi possível criar a entrega. Tente de novo.');
  }

  private startPixPolling(deliveryId: number): void {
    this.stopPixPolling();
    this.pixPollError.set(null);
    this.pixPollTimer = setInterval(async () => {
      try {
        const status = await firstValueFrom(
          this.http.get<PixStatusResponse>(`/v1/deliveries/${deliveryId}/pix-status`)
        );
        if (status.paid) {
          this.stopPixPolling();
          void this.router.navigate(['/loja/entregas', deliveryId]);
        }
      } catch {
        this.pixPollError.set('Erro ao verificar pagamento. Aguarde...');
      }
    }, 5000);
  }

  private stopPixPolling(): void {
    if (this.pixPollTimer !== null) {
      clearInterval(this.pixPollTimer);
      this.pixPollTimer = null;
    }
  }

  protected async copyPixCode(): Promise<void> {
    const code = this.pixQrCode();
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      this.pixCopied.set(true);
      setTimeout(() => this.pixCopied.set(false), 2000);
    } catch { /* ignore */ }
  }

  protected cancelPixPayment(): void {
    this.stopPixPolling();
    this.showPixScreen.set(false);
    this.pixDeliveryId.set(null);
    this.pixQrCode.set(null);
    this.pixQrCodeBase64.set(null);
  }

  private openUpgrade(result: { planName?: string; planLimitCount?: number; planUsed?: number }): void {
    this.upgradePlanName.set(result.planName ?? '');
    this.upgradePlanLimit.set(result.planLimitCount ?? 0);
    this.upgradePlanUsed.set(result.planUsed ?? 0);
    this.showUpgrade.set(true);
  }

  protected onUpgradeDismiss(): void { this.showUpgrade.set(false); }

  // ── Layout v4: modos, despacho, prefill e repetição ───────────────────────

  protected setModo(modo: ModoChamada): void {
    this.modo.set(modo);
    this.setDeliveryMode(modo === 'agendar' ? 'scheduled' : 'immediate');
    if (modo === 'paradas') this.submitLabel.set('Chamar e ir para a próxima parada');
  }

  protected setComoDespachar(v: ComoDespachar): void {
    this.comoDespachar.set(v);
    this.aplicarComoDespachar();
  }

  /** Em cascata = todas as equipes com gente online; escolher = a loja marca. */
  private aplicarComoDespachar(): void {
    if (this.comoDespachar() === 'cascata') {
      this.selectedTeamIds.set(
        new Set(this.teamsOnline().filter((t) => t.couriers.length).map((t) => t.id)),
      );
    }
  }

  protected setProof(v: string): void {
    this.form.controls.proof_method.setValue(v);
  }

  protected setReceipt(v: string): void {
    this.form.controls.receipt_method.setValue(v);
  }

  protected cobra(): boolean {
    return this.receiptMethod() !== 'ja_pago';
  }

  protected setPacote(nome: string): void {
    const pkg = this.packageSizes.find((p) => p.nome === nome);
    if (pkg) {
      this.medidasExatas.set(false);
      this.selectPackage(pkg);
    }
  }

  protected abrirMedidas(): void {
    this.medidasExatas.set(true);
    this.selectedPackage.set('');
  }

  /** Pergunta quem atende e mede a rota assim que endereço e bairro existem. */
  protected async resolveDestino(): Promise<void> {
    const c = this.form.controls;
    if (c.dropoff_address.invalid || !c.dropoff_neighborhood_id.value) return;
    const v = this.form.getRawValue();
    firstValueFrom(
      this.http.post<Rota>('/v1/merchants/me/rota', {
        dropoff_address: v.dropoff_address,
        dropoff_number: v.dropoff_number || null,
        dropoff_neighborhood_id: v.dropoff_neighborhood_id,
        cep: v.cep || null,
      }),
    ).then(
      (r) => this.rota.set(r),
      () => this.rota.set(null),
    );
    await this.resolveTeams();
  }

  private async resolveTeams(): Promise<void> {
    this.resolving.set(true);
    this.resolveError.set(null);
    const v = this.form.getRawValue();
    try {
      const res = await firstValueFrom(
        this.http.post<TeamsForAddressResponse>('/v1/deliveries/teams-for-address', {
          dropoff_address: v.dropoff_address,
          dropoff_number: v.dropoff_number || null,
          dropoff_neighborhood_id: v.dropoff_neighborhood_id,
          cep: v.cep || null,
        }),
      );
      this.zonaId.set(res.zona_id);
      this.zonaNome.set(res.zona_name);
      this.teamsOnline.set(res.teams);
      this.planTaxaPixCents.set(res.plan_taxa_pix_cents ?? 0);
      this.planTaxaServicoCents.set(res.plan_taxa_servico_cents ?? 0);
      if (!this.teamsResolved()) void this.loadCreditBalance();
      this.teamsResolved.set(true);
      const validas = new Set(res.teams.map((t) => t.id));
      this.selectedTeamIds.set(new Set([...this.selectedTeamIds()].filter((id) => validas.has(id))));
      this.aplicarComoDespachar();
    } catch {
      this.resolveError.set('Não foi possível verificar quem atende este endereço. Tente de novo.');
    } finally {
      this.resolving.set(false);
    }
  }

  private async loadFavorites(): Promise<void> {
    try {
      const favs = await this.favoritos.listFavorites();
      this.favoriteIds.set(new Set(favs.map((f) => f.courier_id)));
    } catch {
      /* sem selo de favorito */
    }
  }

  /** ?para= (chamar em uma linha / barra de comando), ?cobrar=1, ?pacote=P|M|G, ?repetir=id. */
  private applyQueryParams(): void {
    const q = this.route.snapshot.queryParamMap;
    const para = q.get('para');
    if (para) this.preencherEndereco(para);
    const pacote = q.get('pacote');
    if (pacote && PACOTE_QUERY[pacote]) {
      this.setPacote(PACOTE_QUERY[pacote]);
      // Veio do balcão: sem "cobrar na entrega" marcado, o pedido já está pago.
      this.setReceipt(q.get('cobrar') === '1' ? 'dinheiro' : 'ja_pago');
    }
    const repetir = Number(q.get('repetir'));
    if (repetir > 0) void this.repetir(repetir);
  }

  /** "Rua Cel. Barbosa, 210, Cidade Nova" → endereço, número e bairro (se casar). */
  private preencherEndereco(texto: string): void {
    const partes = texto.split(',').map((p) => p.trim()).filter(Boolean);
    let endereco = partes.shift() ?? texto;
    let numero = '';
    const resto: string[] = [];
    for (const p of partes) {
      if (!numero && /^\d+[a-z]?$/i.test(p)) numero = p;
      else resto.push(p);
    }
    if (!numero) {
      const m = /^(.*?)[\s,]+(\d+[a-z]?)$/i.exec(endereco);
      if (m) {
        endereco = m[1];
        numero = m[2];
      }
    }
    this.form.patchValue({ dropoff_address: endereco, dropoff_number: numero });
    const norm = (t: string) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const alvo = resto.map(norm);
    if (!alvo.length) return;
    const tentar = () => {
      const n = this.neighborhoods().find((b) => alvo.includes(norm(b.name)));
      if (n) this.form.controls.dropoff_neighborhood_id.setValue(n.id);
      return !!n;
    };
    if (!tentar()) setTimeout(tentar, 1000);
  }

  /** Repetir uma entrega: mesmo endereço, cliente, pacote e recado. */
  protected async repetir(deliveryId: number): Promise<void> {
    this.repetindo.set(true);
    try {
      const d = (await this.service.get(deliveryId)) as DeliveryDetailV4 | null;
      if (!d) {
        this.aviso.set('Não encontramos essa entrega para repetir.');
        return;
      }
      this.form.patchValue({
        dropoff_address: d.dropoff_address ?? '',
        dropoff_number: d.dropoff_number ?? '',
        dropoff_complement: d.dropoff_complement ?? '',
        dropoff_reference: d.dropoff_reference ?? '',
        dropoff_neighborhood_id: d.dropoff_neighborhood_id ?? null,
        recipient_name: d.recipient_name ?? '',
        recipient_phone: d.recipient_phone ? maskPhone(d.recipient_phone.replace(/^\+55/, '')) : '',
        items_description: d.items_description ?? '',
        items_quantity: String(d.items_quantity ?? 1),
        notes: d.notes ?? '',
        weight_kg: d.weight_g ? String(d.weight_g / 1000) : '',
        length_cm: d.length_cm ? String(d.length_cm) : '',
        width_cm: d.width_cm ? String(d.width_cm) : '',
        height_cm: d.height_cm ? String(d.height_cm) : '',
      });
      const pkg = this.packageSizes.find(
        (p) => p.comprimentoCm === d.length_cm && p.larguraCm === d.width_cm && p.alturaCm === d.height_cm,
      );
      if (pkg) this.selectedPackage.set(pkg.nome);
      else if (d.length_cm) this.abrirMedidas();
      this.aviso.set(`Dados da entrega #${d.id} copiados. Confira e chame.`);
    } finally {
      this.repetindo.set(false);
    }
  }

  private ultimaEntregaId: number | null = null;

  /** Atalho R (fora de campos de texto): repete a última entrega da loja. */
  @HostListener('document:keydown', ['$event'])
  protected onAtalho(e: KeyboardEvent): void {
    if (e.key.toLowerCase() !== 'r' || e.ctrlKey || e.metaKey || e.altKey) return;
    const alvo = e.target as HTMLElement | null;
    if (alvo?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
    e.preventDefault();
    void this.repetirUltima();
  }

  protected async repetirUltima(): Promise<void> {
    if (this.ultimaEntregaId === null) {
      try {
        const page = await this.service.list({ limit: 1 });
        this.ultimaEntregaId = page.items[0]?.id ?? null;
      } catch {
        this.ultimaEntregaId = null;
      }
    }
    if (this.ultimaEntregaId === null) {
      this.aviso.set('Ainda não há entrega para repetir.');
      return;
    }
    await this.repetir(this.ultimaEntregaId);
  }

  /** Várias paradas: limpa o destino e o cliente, mantém coleta, pacote e equipes. */
  private proximaParada(deliveryId: number): void {
    this.paradasCriadas.update((l) => [...l, deliveryId]);
    this.form.patchValue({
      dropoff_address: '',
      dropoff_number: '',
      dropoff_complement: '',
      dropoff_reference: '',
      cep: '',
      recipient_name: '',
      recipient_phone: '',
      reference_number: '',
    });
    this.form.controls.dropoff_address.markAsUntouched();
    this.form.controls.recipient_name.markAsUntouched();
    this.form.controls.recipient_phone.markAsUntouched();
    this.rota.set(null);
    this.aviso.set(
      `Parada ${this.paradasCriadas().length} chamada (entrega #${deliveryId}). Preencha a próxima.`,
    );
    this.submitLabel.set('Chamar e ir para a próxima parada');
  }
}

