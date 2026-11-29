import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { firstValueFrom } from 'rxjs';
import { isCpfComplete, isPhoneComplete, maskCnpj, maskCpf, maskPhone, phoneToE164 } from '@jaxego/shared/util/br-format';
import { LegalModalComponent } from '@jaxego/shared/features/legal/legal-modal.component';
import type { LegalTipo } from '@jaxego/shared/features/legal/legal-content';
import { COURIER_ERROR, TERMS_VERSION_LABEL, type KycLevel, type ReferralSource, type VehicleType } from './cadastro.models';
import { CourierCadastroService } from './cadastro.service';
import { checkPhotoQuality } from '../comprovacao/photo-quality';

const DRAFT_KEY = 'jx-courier-onboarding-v4';

interface DocItem {
  kind: 'selfie' | 'cnh' | 'crlv';
  title: string;
  hint: string;
  capture: 'environment' | 'user';
  file: File | null;
  previewUrl: string | null;
  warn: string | null;
}

const SOURCES: { id: ReferralSource; label: string }[] = [
  { id: 'indicacao', label: 'Indicação' },
  { id: 'loja', label: 'Uma loja' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'panfleto', label: 'Panfleto' },
  { id: 'outro', label: 'Outro' },
];

const VEHICLES: { id: VehicleType; label: string }[] = [
  { id: 'moto', label: 'Moto' },
  { id: 'bicicleta', label: 'Bicicleta' },
  { id: 'carro', label: 'Carro' },
  { id: 'a_pe', label: 'A pé' },
];

const EMPTY = {
    area_id: 0, team_id: 0, full_name: '', cpf: '', birth_date: '', phone: '', email: '',
    referral_source: '' as ReferralSource | '',
    vehicle_type: 'moto' as VehicleType, vehicle_plate: '', vehicle_color: '', vehicle_model: '',
    emergency_name: '', emergency_phone: '',
    zip_code: '', street: '', street_number: '', complement: '', neighborhood: '', city: '', state: '',
    bank_code: '', bank_agency: '', bank_account: '', bank_account_digit: '', bank_account_type: 'CC' as 'CC' | 'PP',
    consent: false, whatsapp_opt_in: false,
  };
type FormState = typeof EMPTY;

/**
 * Cadastro do entregador (wireframes v4 E-Cadastro-1 a 4): Dados, Veículo, Receber e Fotos.
 * Tudo fica na memória e é enviado de uma vez no último passo ("Enviar para análise"). O
 * rascunho (sem senha e sem fotos) fica salvo no aparelho. Novos: como conheceu, cor e modelo
 * do veículo, contato de emergência, aceite dos termos (versão 2026-11), avisos por WhatsApp
 * e foto conferida na hora (brilho e nitidez).
 */
@Component({
  selector: 'jx-cadastro-entregador',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonContent, RouterLink, LegalModalComponent],
  template: `
    <ion-content>
      <main class="v4-screen" [attr.aria-busy]="submitting()">
        <div class="v4-row">
          @if (step() === 0) {
            <a class="v4-btn v4-btn--ghost" routerLink="/entrar">Voltar</a>
          } @else {
            <button type="button" class="v4-btn v4-btn--ghost" (click)="back()">Voltar</button>
          }
          <span class="v4-col v4-col--tight">
            <h1 class="v4-h1">{{ titles[step()] }}</h1>
            @if (step() === 0) {<span class="v4-sm v4-muted">Cerca de 5 minutos. O rascunho fica salvo.</span>}
          </span>
        </div>

        <ol class="v4-line" aria-label="Etapas do cadastro">
          @for (l of labels; track l; let i = $index) {
            <li [class.is-done]="i < step()" [class.is-now]="i === step()">{{ l }}</li>
          }
        </ol>

        @if (error(); as e) {<p class="v4-note v4-note--error" role="alert">{{ e }}</p>}

        @switch (step()) {
          @case (0) {
            <div class="v4-col">
              <div class="v4-col v4-col--tight">
                <label class="v4-label" for="c-area">Cidade onde vai entregar</label>
                <select id="c-area" class="v4-input" [value]="areaId()" (change)="onArea($any($event.target).value)">
                  <option value="0" disabled>Selecione a cidade</option>
                  @for (a of areas(); track a.id) {<option [value]="a.id" [selected]="a.id === areaId()">{{ a.name }}</option>}
                </select>
              </div>
              @if (areaId() > 0) {
                <div class="v4-col v4-col--tight">
                  <label class="v4-label" for="c-team">Equipe</label>
                  <select id="c-team" class="v4-input" (change)="set('team_id', +$any($event.target).value)">
                    <option value="0" [selected]="!v().team_id" disabled>Selecione a equipe</option>
                    @for (t of teams(); track t.id) {<option [value]="t.id" [selected]="t.id === v().team_id">{{ t.name }}</option>}
                  </select>
                </div>
              }
              <div class="v4-col v4-col--tight">
                <label class="v4-label" for="c-name">Nome completo, como no documento</label>
                <input id="c-name" class="v4-input" autocomplete="name" maxlength="120" [value]="v().full_name" (input)="set('full_name', $any($event.target).value)" />
              </div>
              <div class="v4-row">
                <div class="v4-col v4-col--tight v4-grow">
                  <label class="v4-label" for="c-cpf">CPF</label>
                  <input id="c-cpf" class="v4-input v4-input--mono" inputmode="numeric" maxlength="14" [value]="v().cpf" (input)="set('cpf', mask('cpf', $any($event.target).value))" [attr.aria-invalid]="v().cpf && !cpfOk() ? 'true' : null" />
                </div>
                <div class="v4-col v4-col--tight v4-grow">
                  <label class="v4-label" for="c-bd">Nascimento</label>
                  <input id="c-bd" class="v4-input v4-input--mono" type="date" [value]="v().birth_date" (input)="set('birth_date', $any($event.target).value)" />
                </div>
              </div>
              @if (v().cpf && !cpfOk()) {<span class="v4-err">CPF incompleto. Confira os 11 dígitos.</span>}
              <div class="v4-col v4-col--tight">
                <label class="v4-label" for="c-tel">Celular com WhatsApp</label>
                <input id="c-tel" class="v4-input v4-input--mono" inputmode="tel" autocomplete="tel" [value]="v().phone" (input)="set('phone', mask('phone', $any($event.target).value))" />
                @if (v().phone && !phoneOk()) {<span class="v4-err">Precisa de DDD e 9 dígitos.</span>}
              </div>
              <div class="v4-col v4-col--tight">
                <label class="v4-label" for="c-mail">E-mail</label>
                <input id="c-mail" type="email" class="v4-input" autocomplete="email" inputmode="email" [value]="v().email" (input)="set('email', $any($event.target).value)" />
              </div>
              <div class="v4-col v4-col--tight">
                <label class="v4-label" for="c-pw">Senha</label>
                <div class="v4-row">
                  <input id="c-pw" class="v4-input v4-grow" [type]="show() ? 'text' : 'password'" autocomplete="new-password" [value]="password()" (input)="password.set($any($event.target).value)" />
                  <button type="button" class="v4-btn v4-btn--ghost" [attr.aria-pressed]="show()" (click)="show.set(!show())">{{ show() ? 'Ocultar' : 'Mostrar' }}</button>
                </div>
                <div class="v4-bar" [class.v4-bar--money]="pwPct() >= 100" role="progressbar" aria-label="Tamanho da senha" [attr.aria-valuenow]="pwPct()" aria-valuemin="0" aria-valuemax="100"><span [style.width.%]="pwPct()"></span></div>
                <span class="v4-sm v4-muted">Mínimo de 10 caracteres.</span>
              </div>
              <div class="v4-col v4-col--tight">
                <label class="v4-label" for="c-pw2">Repita a senha</label>
                <input id="c-pw2" class="v4-input" [type]="show() ? 'text' : 'password'" autocomplete="new-password" [value]="password2()" (input)="password2.set($any($event.target).value)" />
                @if (password2() && password() !== password2()) {<span class="v4-err">As senhas são diferentes.</span>}
              </div>
              <div class="v4-col v4-col--tight">
                <span class="v4-label" id="c-src">Como conheceu o Jaxegô?</span>
                <div class="v4-row v4-row--wrap" role="group" aria-labelledby="c-src">
                  @for (s of sources; track s.id) {
                    <button type="button" class="v4-chip" [class.v4-chip--on]="v().referral_source === s.id" [attr.aria-pressed]="v().referral_source === s.id" (click)="set('referral_source', s.id)">{{ s.label }}</button>
                  }
                </div>
              </div>
              <span class="v4-sm v4-muted">Precisa ter 18 anos ou mais. Se o CPF já tiver cadastro nesta cidade, avisamos por e-mail.</span>
            </div>
          }
          @case (1) {
            <div class="v4-col">
              <div class="v4-col v4-col--tight">
                <span class="v4-label" id="c-veh">Com o que você entrega</span>
                <div class="v4-row v4-row--wrap" role="group" aria-labelledby="c-veh">
                  @for (o of vehicles; track o.id) {
                    <button type="button" class="v4-btn" [class.v4-btn--primary]="v().vehicle_type === o.id" [attr.aria-pressed]="v().vehicle_type === o.id" (click)="set('vehicle_type', o.id)">{{ o.label }}</button>
                  }
                </div>
              </div>
              @if (motorized()) {
                <div class="v4-row">
                  <div class="v4-col v4-col--tight v4-grow">
                    <label class="v4-label" for="c-plate">Placa</label>
                    <input id="c-plate" class="v4-input v4-input--mono" maxlength="8" autocapitalize="characters" [value]="v().vehicle_plate" (input)="set('vehicle_plate', $any($event.target).value.toUpperCase())" />
                  </div>
                  <div class="v4-col v4-col--tight v4-grow">
                    <label class="v4-label" for="c-color">Cor</label>
                    <input id="c-color" class="v4-input" maxlength="30" [value]="v().vehicle_color" (input)="set('vehicle_color', $any($event.target).value)" />
                  </div>
                </div>
                <div class="v4-col v4-col--tight">
                  <label class="v4-label" for="c-model">Modelo</label>
                  <input id="c-model" class="v4-input" maxlength="60" [value]="v().vehicle_model" (input)="set('vehicle_model', $any($event.target).value)" />
                </div>
                <span class="v4-sm v4-muted">O cliente vê "{{ vehicleLine() }}" no rastreio e reconhece você na porta.</span>
              } @else {
                <p class="v4-note v4-sm">Bicicleta e a pé: a placa some e os documentos do veículo não são pedidos.</p>
              }
              <div class="v4-card">
                <span class="v4-title">Contato de emergência</span>
                <span class="v4-sm v4-muted">Só avisamos essa pessoa se você apertar Ajuda durante uma corrida. Pode pular e preencher depois.</span>
                <div class="v4-col v4-col--tight">
                  <label class="v4-label" for="c-en">Nome</label>
                  <input id="c-en" class="v4-input" maxlength="120" [value]="v().emergency_name" (input)="set('emergency_name', $any($event.target).value)" />
                </div>
                <div class="v4-col v4-col--tight">
                  <label class="v4-label" for="c-ep">Celular</label>
                  <input id="c-ep" class="v4-input v4-input--mono" inputmode="tel" [value]="v().emergency_phone" (input)="set('emergency_phone', mask('phone', $any($event.target).value))" />
                </div>
              </div>
            </div>
          }
          @case (2) {
            <div class="v4-col">
              <div class="v4-row">
                <div class="v4-col v4-col--tight v4-grow">
                  <label class="v4-label" for="c-cep">CEP</label>
                  <input id="c-cep" class="v4-input v4-input--mono" inputmode="numeric" maxlength="9" [value]="v().zip_code" (input)="onCep($any($event.target).value)" />
                </div>
                @if (cepFound()) {<span class="v4-chip v4-chip--ok"><span class="v4-dot v4-dot--ok"></span>endereço encontrado</span>}
              </div>
              <div class="v4-col v4-col--tight"><label class="v4-label" for="c-st">Rua</label><input id="c-st" class="v4-input" [value]="v().street" (input)="set('street', $any($event.target).value)" /></div>
              <div class="v4-row">
                <div class="v4-col v4-col--tight v4-grow"><label class="v4-label" for="c-no">Número</label><input id="c-no" class="v4-input v4-input--mono" maxlength="10" [value]="v().street_number" (input)="set('street_number', $any($event.target).value)" /></div>
                <div class="v4-col v4-col--tight v4-grow"><label class="v4-label" for="c-cp">Complemento</label><input id="c-cp" class="v4-input" maxlength="60" [value]="v().complement" (input)="set('complement', $any($event.target).value)" /></div>
              </div>
              <div class="v4-row">
                <div class="v4-col v4-col--tight v4-grow"><label class="v4-label" for="c-nb">Bairro</label><input id="c-nb" class="v4-input" [value]="v().neighborhood" (input)="set('neighborhood', $any($event.target).value)" /></div>
                <div class="v4-col v4-col--tight v4-grow"><label class="v4-label" for="c-ct">Cidade</label><input id="c-ct" class="v4-input" [value]="v().city" (input)="set('city', $any($event.target).value)" /></div>
              </div>
              <div class="v4-card">
                <span class="v4-title">Conta para receber o frete</span>
                <span class="v4-sm v4-muted">Precisa estar no seu CPF. O frete pago por cartão ou Pix cai nela.</span>
                <div class="v4-col v4-col--tight">
                  <label class="v4-label" for="c-bank">Banco</label>
                  <select id="c-bank" class="v4-input" (focus)="loadBanks()" (change)="set('bank_code', $any($event.target).value)">
                    <option value="" [selected]="!v().bank_code">Escolha o banco</option>
                    @if (v().bank_code && !bankList().length) {<option [value]="v().bank_code" selected>{{ v().bank_code }}</option>}
                    @for (b of bankList(); track b.ispb) {<option [value]="b.code" [selected]="'' + b.code === v().bank_code">{{ b.code }} {{ b.name }}</option>}
                  </select>
                </div>
                <div class="v4-row">
                  <div class="v4-col v4-col--tight v4-grow"><label class="v4-label" for="c-ag">Agência</label><input id="c-ag" class="v4-input v4-input--mono" inputmode="numeric" maxlength="10" [value]="v().bank_agency" (input)="set('bank_agency', $any($event.target).value)" /></div>
                  <div class="v4-col v4-col--tight v4-grow"><label class="v4-label" for="c-ac">Conta</label><input id="c-ac" class="v4-input v4-input--mono" inputmode="numeric" maxlength="20" [value]="v().bank_account" (input)="set('bank_account', $any($event.target).value)" /></div>
                  <div class="v4-col v4-col--tight"><label class="v4-label" for="c-ad">Dígito</label><input id="c-ad" class="v4-input v4-input--mono" maxlength="2" [value]="v().bank_account_digit" (input)="set('bank_account_digit', $any($event.target).value)" /></div>
                </div>
                <div class="v4-row" role="group" aria-label="Tipo de conta">
                  <button type="button" class="v4-chip" [class.v4-chip--on]="v().bank_account_type === 'CC'" [attr.aria-pressed]="v().bank_account_type === 'CC'" (click)="set('bank_account_type', 'CC')">Corrente</button>
                  <button type="button" class="v4-chip" [class.v4-chip--on]="v().bank_account_type === 'PP'" [attr.aria-pressed]="v().bank_account_type === 'PP'" (click)="set('bank_account_type', 'PP')">Poupança</button>
                </div>
              </div>
              <span class="v4-sm v4-muted">Sem conta agora? Pule. Você recebe só em dinheiro ou Pix direto do cliente até completar.</span>
            </div>
          }
          @default {
            <div class="v4-col">
              @for (d of docs(); track d.kind) {
                <div class="v4-card">
                  <div class="v4-row">
                    @if (d.previewUrl) {<img class="jx-cad__thumb" [src]="d.previewUrl" [alt]="'Foto: ' + d.title" />} @else {<span class="jx-cad__thumb jx-cad__thumb--empty" aria-hidden="true">vazio</span>}
                    <span class="v4-col v4-col--tight v4-grow">
                      <span class="v4-title">{{ d.title }}</span>
                      <span class="v4-sm" [class.v4-muted]="!d.file">{{ d.file ? 'foto pronta' : d.hint }}</span>
                    </span>
                    <label class="v4-btn" [class.v4-btn--ghost]="!!d.file">
                      {{ d.file ? 'Trocar' : 'Tirar foto' }}
                      <input class="jx-cad__file" type="file" accept="image/*" [attr.capture]="d.capture" (change)="onDoc(d.kind, $event)" [attr.aria-label]="(d.file ? 'Trocar ' : 'Tirar foto de ') + d.title" />
                    </label>
                  </div>
                  @if (d.warn) {<p class="v4-note v4-note--warn v4-sm" role="alert">{{ d.warn }}</p>}
                </div>
              }
              <span class="v4-sm v4-muted">A foto é conferida na hora: se estiver escura, clara demais ou tremida, avisamos para você tirar outra antes de enviar.</span>
              <div class="v4-card">
                <div class="v4-row">
                  <span class="v4-title v4-grow">Tem MEI?</span>
                  <button type="button" class="v4-toggle" role="switch" [attr.aria-checked]="hasMei()" aria-label="Tenho MEI" (click)="hasMei.set(!hasMei())"></button>
                </div>
                @if (hasMei()) {
                  <label class="v4-label" for="c-cnpj">CNPJ do MEI</label>
                  <input id="c-cnpj" class="v4-input v4-input--mono" maxlength="18" [value]="cnpj()" (input)="cnpj.set(maskCnpjV($any($event.target).value))" />
                }
                <span class="v4-sm v4-muted">Sem MEI você entrega só com pagamento direto do cliente. Dá para regularizar depois.</span>
              </div>
              <label class="v4-row">
                <input type="checkbox" [checked]="v().consent" (change)="set('consent', !v().consent)" />
                <span>
                  Li e aceito os <button type="button" class="v4-link" (click)="legal.set('termos')">Termos</button> e a
                  <button type="button" class="v4-link" (click)="legal.set('privacidade')">Privacidade</button>, versão <span class="v4-mono">{{ termsVersion }}</span>
                </span>
              </label>
              <label class="v4-row">
                <input type="checkbox" [checked]="v().whatsapp_opt_in" (change)="set('whatsapp_opt_in', !v().whatsapp_opt_in)" />
                <span>Quero avisos por WhatsApp</span>
              </label>
            </div>
          }
        }

        @if (submitting()) {<p class="v4-note" role="status">{{ progress() }}</p>}
        <span class="v4-spacer"></span>
        <div class="v4-row">
          @if (step() === 2) {<button type="button" class="v4-btn v4-btn--flex" (click)="skipBank()">Pular</button>}
          <button type="button" class="v4-btn v4-btn--primary v4-btn--xl v4-btn--flex" [disabled]="submitting()" (click)="next()">
            {{ step() === 3 ? 'Enviar para análise' : 'Continuar' }}
          </button>
        </div>
        @if (step() === 3) {<span class="v4-sm v4-muted">Tudo é enviado agora, de uma vez.</span>}
      </main>
      @if (legal(); as tipo) {<jx-legal-modal [tipo]="tipo" (fechar)="legal.set(null)" />}
    </ion-content>
  `,
  styles: [
    `
      .jx-cad__thumb { width: 56px; height: 56px; border-radius: var(--jx-radius-md); object-fit: cover; flex: none; }
      .jx-cad__thumb--empty { display: grid; place-items: center; border: 1px dashed var(--border-strong); color: var(--text-muted); font-size: var(--jx-text-xs); }
      label.v4-btn { position: relative; overflow: hidden; }
      .jx-cad__file { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
    `,
  ],
})
export class CadastroEntregadorPage implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly couriers = inject(CourierCadastroService);
  private readonly router = inject(Router);

  protected readonly labels = ['Dados', 'Veículo', 'Receber', 'Fotos'];
  protected readonly titles = ['Seus dados', 'Veículo e segurança', 'Endereço e recebimento', 'Fotos dos documentos'];
  protected readonly sources = SOURCES;
  protected readonly vehicles = VEHICLES;
  protected readonly termsVersion = TERMS_VERSION_LABEL;

  protected readonly step = signal(0);
  protected readonly error = signal<string | null>(null);
  protected readonly submitting = signal(false);
  protected readonly progress = signal('');
  protected readonly show = signal(false);
  protected readonly legal = signal<LegalTipo | null>(null);
  protected readonly areas = signal<{ id: number; name: string; level: KycLevel }[]>([]);
  protected readonly teams = signal<{ id: number; name: string }[]>([]);
  protected readonly bankList = signal<{ ispb: string; name: string; code: number | null }[]>([]);
  protected readonly cepFound = signal(false);
  protected readonly password = signal('');
  protected readonly password2 = signal('');
  protected readonly hasMei = signal(false);
  protected readonly cnpj = signal('');
  protected readonly docs = signal<DocItem[]>([]);

  protected readonly v = signal<FormState>({ ...EMPTY });
  protected readonly areaId = computed(() => this.v().area_id);
  protected readonly cpfOk = computed(() => isCpfComplete(this.v().cpf));
  protected readonly phoneOk = computed(() => isPhoneComplete(this.v().phone));
  protected readonly motorized = computed(() => ['moto', 'carro'].includes(this.v().vehicle_type));
  protected readonly pwPct = computed(() => Math.min(100, Math.round((this.password().length / 10) * 100)));
  protected readonly vehicleLine = computed(() => {
    const { vehicle_type, vehicle_color, vehicle_plate } = this.v();
    const base = vehicle_type === 'carro' ? 'carro' : 'moto';
    return [base, vehicle_color.toLowerCase()].filter(Boolean).join(' ') + (vehicle_plate ? `, placa ${vehicle_plate}` : '');
  });
  private level: KycLevel = 'simples';
  protected maskCnpjV = maskCnpj;

  constructor() {
    this.restore();
  }

  async ngOnInit(): Promise<void> {
    try {
      const data = await firstValueFrom(this.http.get<{ id: number; name: string; kyc_level: string }[]>('/v1/areas/public'));
      this.areas.set(data.map((a) => ({ id: a.id, name: a.name, level: a.kyc_level === 'completa' ? 'completa' : 'simples' })));
    } catch {
      /* sem áreas: o select fica vazio */
    }
    if (this.v().area_id) {
      this.applyLevel();
      void this.loadTeams(this.v().area_id);
    }
  }

  protected set<K extends keyof FormState>(k: K, val: FormState[K]): void {
    this.v.update((s) => ({ ...s, [k]: val }));
    this.error.set(null);
  }

  protected mask(kind: 'cpf' | 'phone', val: string): string {
    return kind === 'cpf' ? maskCpf(val) : maskPhone(val);
  }

  protected async onArea(raw: string): Promise<void> {
    const id = Number(raw);
    this.v.update((s) => ({ ...s, area_id: id, team_id: 0 }));
    this.applyLevel();
    await this.loadTeams(id);
  }

  private applyLevel(): void {
    this.level = this.areas().find((a) => a.id === this.v().area_id)?.level ?? 'simples';
    const keep = new Map(this.docs().map((d) => [d.kind, d]));
    const base: DocItem[] = [{ kind: 'selfie', title: 'Selfie com documento', hint: 'Confirma que é você de verdade', capture: 'user', file: null, previewUrl: null, warn: null }];
    if (this.level === 'completa') {
      base.push(
        { kind: 'cnh', title: 'CNH aberta, com EAR', hint: 'Frente e verso, com boa luz', capture: 'environment', file: null, previewUrl: null, warn: null },
        { kind: 'crlv', title: 'Documento da moto (CRLV)', hint: 'CRLV, frente inteira', capture: 'environment', file: null, previewUrl: null, warn: null },
      );
    }
    this.docs.set(base.map((d) => keep.get(d.kind) ?? d));
  }

  private async loadTeams(areaId: number): Promise<void> {
    this.teams.set(areaId ? await this.couriers.listTeams(areaId).catch(() => []) : []);
  }

  protected async onCep(value: string): Promise<void> {
    const digits = value.replace(/\D/g, '').slice(0, 8);
    this.set('zip_code', digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits);
    this.cepFound.set(false);
    if (digits.length !== 8) return;
    try {
      const d = await firstValueFrom(this.http.get<{ logradouro: string; bairro: string; localidade: string; uf: string; erro?: boolean }>(`https://viacep.com.br/ws/${digits}/json/`));
      if (!d.erro) {
        this.v.update((s) => ({ ...s, street: d.logradouro || s.street, neighborhood: d.bairro || s.neighborhood, city: d.localidade || s.city, state: d.uf || s.state }));
        this.cepFound.set(true);
      }
    } catch {
      /* digita à mão */
    }
  }

  protected async loadBanks(): Promise<void> {
    if (this.bankList().length) return;
    try {
      const data = await firstValueFrom(this.http.get<{ ispb: string; name: string; code: number | null }[]>('https://brasilapi.com.br/api/banks/v1'));
      this.bankList.set(data.filter((b) => b.name && b.code).sort((a, b) => a.name.localeCompare(b.name)));
    } catch {
      /* fica sem lista */
    }
  }

  protected async onDoc(kind: DocItem['kind'], ev: Event): Promise<void> {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const q = await checkPhotoQuality(file);
    this.docs.update((list) =>
      list.map((d) => {
        if (d.kind !== kind) return d;
        if (d.previewUrl) URL.revokeObjectURL(d.previewUrl);
        return { ...d, file, previewUrl: URL.createObjectURL(file), warn: q.ok ? null : q.message };
      }),
    );
    this.error.set(null);
  }

  protected back(): void {
    this.error.set(null);
    this.step.update((s) => Math.max(0, s - 1));
  }

  protected skipBank(): void {
    this.v.update((s) => ({ ...s, bank_code: '', bank_agency: '', bank_account: '', bank_account_digit: '' }));
    this.step.set(3);
  }

  protected async next(): Promise<void> {
    this.error.set(null);
    const s = this.v();
    if (this.step() === 0) {
      if (!s.area_id || !s.team_id) return this.error.set('Escolha a cidade e a equipe.');
      if (s.full_name.trim().length < 2) return this.error.set('Digite seu nome completo.');
      if (!this.cpfOk()) return this.error.set('CPF incompleto. Confira os 11 dígitos.');
      if (!this.phoneOk()) return this.error.set('Celular precisa de DDD e 9 dígitos.');
      if (!/^\S+@\S+\.\S+$/.test(s.email)) return this.error.set('Confira o e-mail.');
      if (this.password().length < 10) return this.error.set('A senha precisa ter pelo menos 10 caracteres.');
      if (this.password() !== this.password2()) return this.error.set('As senhas são diferentes.');
    }
    if (this.step() === 1 && s.emergency_phone && !isPhoneComplete(s.emergency_phone)) {
      return this.error.set('O celular do contato de emergência precisa de DDD e 9 dígitos.');
    }
    if (this.step() < 3) {
      this.persist();
      this.step.update((x) => x + 1);
      return;
    }
    await this.submit();
  }

  private async submit(): Promise<void> {
    const s = this.v();
    const missing = this.docs().filter((d) => !d.file);
    if (missing.length) return this.error.set(`Falta a foto: ${missing.map((d) => d.title).join(', ')}.`);
    if (!s.consent) return this.error.set('Aceite os Termos e a Privacidade para enviar.');
    this.submitting.set(true);
    this.progress.set('Criando sua conta…');
    const motor = this.motorized();
    const result = await this.couriers.signup({
      area_id: s.area_id,
      cpf: s.cpf.replace(/\D/g, ''),
      full_name: s.full_name.trim(),
      phone_e164: phoneToE164(s.phone),
      email: s.email.trim(),
      password: this.password(),
      vehicle_type: s.vehicle_type,
      vehicle_plate: motor ? s.vehicle_plate || null : null,
      vehicle_color: motor ? s.vehicle_color || null : null,
      vehicle_model: motor ? s.vehicle_model || null : null,
      team_id: s.team_id,
      consent: true,
      whatsapp_opt_in: s.whatsapp_opt_in,
      referral_source: s.referral_source || null,
      emergency_contact_name: s.emergency_name.trim().length >= 2 ? s.emergency_name.trim() : null,
      emergency_contact_phone_e164: s.emergency_phone && isPhoneComplete(s.emergency_phone) ? phoneToE164(s.emergency_phone) : null,
      birth_date: s.birth_date || null,
      zip_code: s.zip_code.replace(/\D/g, '') || null,
      street: s.street || null,
      street_number: s.street_number || null,
      complement: s.complement || null,
      neighborhood: s.neighborhood || null,
      city: s.city || null,
      state: s.state || null,
      bank_code: s.bank_code || null,
      bank_agency: s.bank_agency || null,
      bank_account: s.bank_account || null,
      bank_account_digit: s.bank_account_digit || null,
      bank_account_type: s.bank_code ? s.bank_account_type : null,
    });
    if (!result.ok || !result.data) {
      this.submitting.set(false);
      this.error.set(
        result.code === COURIER_ERROR.EXISTS
          ? (result.message ?? 'Você já tem cadastro nessa cidade. Recupere o acesso.')
          : (result.message ?? 'Não foi possível concluir agora. Tente de novo.'),
      );
      return;
    }
    const id = result.data.courier_id;
    const cnpj = this.cnpj().replace(/\D/g, '');
    let meiPending = !this.hasMei();
    if (this.hasMei() && cnpj.length === 14) {
      this.progress.set('Salvando o MEI…');
      meiPending = (await this.couriers.submitMei(id, cnpj)) !== false ? false : true;
    }
    const withFile = this.docs().filter((d) => d.file);
    for (let i = 0; i < withFile.length; i++) {
      this.progress.set(`Enviando ${withFile[i].title} (${i + 1}/${withFile.length})…`);
      await this.upload(id, withFile[i]);
    }
    this.clear();
    this.submitting.set(false);
    void this.router.navigate(['/entregador/cadastro/em-analise'], { queryParams: { mei_pending: meiPending ? 1 : 0, c: id } });
  }

  private async upload(id: number, d: DocItem): Promise<void> {
    if (!d.file) return;
    try {
      const sha = await this.sha(d.file);
      const presign = await this.couriers.presignDocument(id, { kind: d.kind, sha256_client: sha, content_type: 'image/jpeg' });
      if (presign && (await this.couriers.uploadToStorage(presign, d.file))) await this.couriers.completeDocument(id, presign.document_id);
    } catch {
      /* a conta já existe em análise; reenvia pelo Perfil */
    }
  }

  private async sha(file: Blob): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Rascunho: nunca guarda senha nem fotos.
  private persist(): void {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ v: this.v(), step: this.step() }));
    } catch {
      /* ignora */
    }
  }

  private restore(): void {
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      const d = JSON.parse(raw) as { v: FormState; step: number };
      this.v.set({ ...this.v(), ...d.v, consent: false });
      this.step.set(0); // a senha não é guardada: recomeça pelos dados
    } catch {
      /* rascunho corrompido */
    }
  }

  private clear(): void {
    try {
      sessionStorage.removeItem(DRAFT_KEY);
    } catch {
      /* ignora */
    }
  }
}
