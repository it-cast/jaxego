import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { DocCardComponent, DotsLoaderComponent } from '@jaxego/shared/components';
import { CourierDocumentItem, CourierProfile, EntregadorService } from '../entregador.service';
import { CourierCadastroService } from '../cadastro/cadastro.service';
import { EntregadorV4Service, brl } from '../v4/v4.service';

/**
 * Documentos e conta (wireframe v4 E-Documentos): aviso de CNH vencendo, status de cada
 * documento (com validade), veículo (cor e modelo), contato de emergência, meta do dia,
 * avisos por WhatsApp e o aceite dos termos.
 */
@Component({
  selector: 'jx-documentacao',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonContent, FormsModule, RouterLink, DocCardComponent, DotsLoaderComponent],
  template: `
    <ion-content>
      @if (loading()) {
        <jx-dots-loader />
      } @else if (profile()) {
        @let p = profile()!;
        <div class="v4-screen">
          <div class="v4-row">
            <a class="v4-btn v4-btn--ghost" routerLink="/entregador/perfil">Voltar</a>
            <h1 class="v4-h1">Documentos e conta</h1>
          </div>

          @if (cnhAlert(); as a) {
            <div class="v4-note v4-note--warn" role="alert">
              <span class="v4-title">{{ a.title }}</span>
              <span class="v4-sm">{{ a.text }}</span>
              <button type="button" class="v4-btn" (click)="openResend(a.doc)">Enviar CNH nova</button>
            </div>
          }

          <div class="v4-card v4-card--flush">
            @for (d of p.documents; track d.id) {
              <div class="v4-item">
                <span class="v4-col v4-col--tight v4-grow">
                  <span class="v4-title">{{ docLabel(d.kind) }}</span>
                  <span class="v4-sm">
                    <span class="v4-dot" [class.v4-dot--ok]="d.status === 'approved'" [class.v4-dot--err]="d.status === 'rejected'" [class.v4-dot--warn]="d.status === 'pending' || d.status === 'pending_upload'"></span>
                    {{ statusLabel(d.status) }}@if (d.expires_at && d.status === 'approved') {, vence <span class="v4-mono">{{ fmtDate(d.expires_at) }}</span>}
                  </span>
                  @if (d.status === 'rejected' && d.reject_reason) {
                    <span class="v4-err">Motivo: {{ reasonLabel(d.reject_reason) }}@if (d.reject_detail) {, {{ d.reject_detail }}}</span>
                  }
                </span>
                @if (d.status === 'rejected') {
                  <button type="button" class="v4-btn" (click)="openResend(d)">Reenviar</button>
                } @else if (d.kind !== 'mei') {
                  <button type="button" class="v4-btn v4-btn--ghost" (click)="openResend(d)">Atualizar</button>
                }
              </div>
            }
            @if (!hasKind('mei')) {
              <div class="v4-item">
                <span class="v4-col v4-col--tight v4-grow">
                  <span class="v4-title">MEI</span>
                  <span class="v4-sm v4-muted">não informado: só pagamento direto</span>
                </span>
              </div>
            }
          </div>

          <div class="v4-card">
            <div class="v4-row">
              <span class="v4-title v4-grow">Seus dados</span>
              <button type="button" class="v4-btn v4-btn--ghost" (click)="editing.set(!editing())">{{ editing() ? 'Fechar' : 'Editar' }}</button>
            </div>
            @if (editing()) {
              <div class="v4-col">
                <label class="v4-label" for="vm">Modelo do veículo</label>
                <input id="vm" class="v4-input" maxlength="60" [(ngModel)]="vModel" />
                <label class="v4-label" for="vc">Cor do veículo</label>
                <input id="vc" class="v4-input" maxlength="30" [(ngModel)]="vColor" />
                <label class="v4-label" for="en">Contato de emergência (nome)</label>
                <input id="en" class="v4-input" maxlength="80" [(ngModel)]="eName" />
                <label class="v4-label" for="ep">Telefone do contato (com DDD)</label>
                <input id="ep" class="v4-input v4-input--mono" inputmode="tel" maxlength="16" [(ngModel)]="ePhone" />
                <label class="v4-label" for="mg">Meta do dia (R$)</label>
                <input id="mg" class="v4-input v4-input--mono" inputmode="decimal" [(ngModel)]="goal" />
                @if (msg()) {<p class="v4-sm" [class.v4-err]="msgErr()" role="status">{{ msg() }}</p>}
                <button type="button" class="v4-btn v4-btn--primary" [disabled]="saving()" (click)="save()">{{ saving() ? 'Salvando…' : 'Salvar' }}</button>
              </div>
            } @else {
              <div class="v4-row v4-sm"><span class="v4-grow">Veículo</span><span class="v4-muted">{{ vehicleLine() }}</span></div>
              <div class="v4-row v4-sm"><span class="v4-grow">Contato de emergência</span><span class="v4-muted">{{ p.emergency_contact_name ?? 'não informado' }}@if (p.emergency_contact_phone_masked) {, <span class="v4-mono">{{ p.emergency_contact_phone_masked }}</span>}</span></div>
              <div class="v4-row v4-sm"><span class="v4-grow">Meta do dia</span><span class="v4-mono">{{ p.daily_goal_cents ? brl(p.daily_goal_cents) : 'sem meta' }}</span></div>
            }
            <div class="v4-row">
              <span class="v4-grow">Avisos por WhatsApp</span>
              <button type="button" class="v4-toggle" role="switch" [attr.aria-checked]="whats()" aria-label="Avisos por WhatsApp" (click)="toggleWhats()"></button>
            </div>
          </div>

          @if (p.terms_version) {
            <span class="v4-sm v4-muted">
              Termos e privacidade: você aceitou a versão <span class="v4-mono">{{ p.terms_version }}</span>@if (p.terms_accepted_at) { em <span class="v4-mono">{{ fmtDate(p.terms_accepted_at) }}</span>}.
              <a class="v4-link" routerLink="/termos">Ler os termos</a>
            </span>
          }

          @if (resendDoc()) {
            <div class="jx-docs__backdrop" role="presentation" (click)="closeResend()" (keyup.escape)="closeResend()"></div>
            <div class="v4-sheet jx-docs__modal" role="dialog" aria-modal="true" aria-label="Reenviar documento">
              <h2 class="v4-h1">Enviar {{ docLabel(resendDoc()!.kind) }}</h2>
              <jx-doc-card
                [title]="docLabel(resendDoc()!.kind)"
                mode="edit"
                status="pending_upload"
                [captureMode]="resendDoc()!.kind === 'selfie' ? 'user' : 'environment'"
                purpose="Selecione a nova foto"
                [previewUrl]="resendPreview()"
                [hideBadge]="true"
                uploadState="idle"
                (fileSelected)="onFile($event)"
              />
              @if (resendError()) { <p class="v4-err" role="alert">{{ resendError() }}</p> }
              <div class="v4-row">
                <button type="button" class="v4-btn v4-btn--flex" [disabled]="uploading()" (click)="closeResend()">Cancelar</button>
                <button type="button" class="v4-btn v4-btn--primary v4-btn--flex" [disabled]="!resendFile() || uploading()" (click)="submitResend()">
                  {{ uploading() ? 'Enviando…' : 'Enviar' }}
                </button>
              </div>
            </div>
          }
        </div>
      }
    </ion-content>
  `,
  styles: [`
    .jx-docs__backdrop { position: fixed; inset: 0; z-index: 60; background: var(--surface-overlay); }
    .jx-docs__modal { position: fixed; bottom: 0; left: 0; right: 0; z-index: 70; max-height: 85vh; overflow-y: auto; }
  `],
})
export class DocumentacaoPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly svc = inject(EntregadorService);
  private readonly cadastroSvc = inject(CourierCadastroService);

  protected readonly loading = signal(true);
  protected readonly profile = signal<CourierProfile | null>(null);
  protected readonly resendDoc = signal<CourierDocumentItem | null>(null);
  protected readonly resendFile = signal<File | null>(null);
  protected readonly resendPreview = signal<string | null>(null);
  protected readonly resendError = signal<string | null>(null);
  protected readonly uploading = signal(false);
  private readonly v4 = inject(EntregadorV4Service);
  protected readonly brl = brl;
  protected readonly editing = signal(false);
  protected readonly saving = signal(false);
  protected readonly msg = signal<string | null>(null);
  protected readonly msgErr = signal(false);
  protected readonly whats = signal(false);
  protected vModel = '';
  protected vColor = '';
  protected eName = '';
  protected ePhone = '';
  protected goal = '';

  protected readonly cnhAlert = computed(() => {
    const doc = this.profile()?.documents.find((d) => d.kind === 'cnh');
    if (!doc?.expires_at) return null;
    const days = Math.ceil((new Date(doc.expires_at).getTime() - Date.now()) / 86_400_000);
    if (days > 60) return null;
    const when = this.fmtDate(doc.expires_at);
    return {
      doc,
      title: days < 0 ? 'Sua CNH venceu' : `Sua CNH vence em ${days} ${days === 1 ? 'dia' : 'dias'}`,
      text: `Envie a nova antes de ${when} para não ficar offline. Avisamos de novo com 15 e com 3 dias.`,
    };
  });
  protected readonly vehicleLine = computed(() => {
    const p = this.profile();
    return [p?.vehicle_model, p?.vehicle_color].filter(Boolean).join(' ') || 'não informado';
  });

  async ngOnInit(): Promise<void> {
    const id = this.auth.me()?.courier_id;
    if (!id) return;
    const p = await this.svc.profile(id);
    this.profile.set(p);
    if (p) {
      this.whats.set(!!p.whatsapp_opt_in);
      this.vModel = p.vehicle_model ?? '';
      this.vColor = p.vehicle_color ?? '';
      this.eName = p.emergency_contact_name ?? '';
      this.goal = p.daily_goal_cents ? (p.daily_goal_cents / 100).toFixed(2).replace('.', ',') : '';
    }
    this.loading.set(false);
  }

  protected hasKind(k: string): boolean {
    return !!this.profile()?.documents.some((d) => d.kind === k);
  }

  protected fmtDate(iso: string): string {
    return new Date(iso).toLocaleDateString('pt-BR');
  }

  protected async toggleWhats(): Promise<void> {
    const id = this.auth.me()?.courier_id;
    if (!id) return;
    const next = !this.whats();
    this.whats.set(next);
    if (!(await this.v4.updateExtras(id, { whatsapp_opt_in: next }))) this.whats.set(!next);
  }

  protected async save(): Promise<void> {
    const id = this.auth.me()?.courier_id;
    if (!id) return;
    const goalNum = parseFloat(this.goal.replace(',', '.'));
    const phoneDigits = this.ePhone.replace(/\D/g, '');
    const data: Parameters<EntregadorV4Service['updateExtras']>[1] = {
      vehicle_model: this.vModel.trim() || null,
      vehicle_color: this.vColor.trim() || null,
      emergency_contact_name: this.eName.trim() || null,
      daily_goal_cents: Number.isFinite(goalNum) && goalNum > 0 ? Math.round(goalNum * 100) : null,
    };
    if (phoneDigits) data.emergency_contact_phone_e164 = `+55${phoneDigits.replace(/^55/, '')}`;
    this.saving.set(true);
    const ok = await this.v4.updateExtras(id, data);
    this.saving.set(false);
    this.msgErr.set(!ok);
    this.msg.set(ok ? 'Salvo.' : 'Não deu para salvar. Confira os campos e tente de novo.');
    if (ok) {
      this.profile.set(await this.svc.profile(id));
      this.editing.set(false);
    }
  }

  protected docLabel(kind: string): string {
    return { selfie: 'CPF + Selfie', cnh: 'CNH com EAR', crlv: 'CRLV', mei: 'MEI', antecedentes: 'Antecedentes' }[kind] ?? kind;
  }
  protected statusLabel(s: string): string {
    return { approved: 'Aprovado', rejected: 'Reprovado', pending: 'Em analise', pending_upload: 'Aguardando envio' }[s] ?? s;
  }
  protected reasonLabel(r: string | null): string {
    return r ? ({ ilegivel: 'Ilegivel', sem_ear: 'Sem EAR', vencida: 'Vencida', nao_confere: 'Nao confere', outro: 'Outro' }[r] ?? r) : '';
  }

  protected openResend(doc: CourierDocumentItem): void { this.resendDoc.set(doc); this.resendFile.set(null); this.resendPreview.set(null); this.resendError.set(null); }
  protected closeResend(): void { if (!this.uploading()) { this.resendDoc.set(null); } }
  protected onFile(file: File): void { this.resendFile.set(file); this.resendPreview.set(URL.createObjectURL(file)); this.resendError.set(null); }

  protected async submitResend(): Promise<void> {
    const doc = this.resendDoc(); const file = this.resendFile(); const id = this.auth.me()?.courier_id;
    if (!doc || !file || !id) return;
    this.uploading.set(true);
    try {
      const sha = await this.sha256(file);
      const presign = await this.cadastroSvc.presignDocument(id, { kind: doc.kind as 'selfie' | 'cnh' | 'crlv' | 'mei' | 'antecedentes', sha256_client: sha, content_type: 'image/jpeg' });
      if (!presign) { this.resendError.set('Erro ao iniciar envio.'); return; }
      const ok = await this.cadastroSvc.uploadToStorage(presign, file);
      if (!ok) { this.resendError.set('Falha no envio.'); return; }
      await this.cadastroSvc.completeDocument(id, presign.document_id);
      this.profile.update(p => p ? { ...p, documents: p.documents.map(d => d.id === doc.id ? { ...d, status: 'pending', reject_reason: null, reject_detail: null } : d) } : p);
      this.uploading.set(false); this.closeResend();
    } catch { this.resendError.set('Erro inesperado.'); } finally { this.uploading.set(false); }
  }

  private async sha256(file: Blob): Promise<string> {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
}
