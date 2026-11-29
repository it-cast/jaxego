import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  HostListener,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  KycReviewRowComponent,
  type ReviewDecision,
  type ReviewStatus,
} from '../admin/kyc/review-row.component';
import { EquipeKycService, type CourierDetail, type CourierListItem } from './equipe-kyc.service';

interface ReviewItem {
  documentId: number;
  kind: string;
  title: string;
  status: ReviewStatus;
  meta: string;
  thumbUrl: string | null;
  thumbState: 'loading' | 'ready' | 'error';
  rejectReason: string | null;
  rejectDetail: string | null;
}

const KIND_LABELS: Record<string, string> = {
  selfie: 'Selfie com documento',
  cnh: 'CNH com EAR',
  crlv: 'CRLV',
  antecedentes: 'Antecedentes',
  mei: 'MEI',
};

function timeAgo(iso: string | null): string {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `enviada há ${mins}min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `enviada há ${hours}h`;
  return `enviada há ${Math.floor(hours / 24)}d`;
}

@Component({
  selector: 'jx-equipe-kyc-detalhe',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, KycReviewRowComponent],
  template: `
    @if (registeringOnPlatform()) {
      <div class="jx-kyc-det__overlay" role="status" aria-live="polite" aria-busy="true">
        <div class="jx-kyc-det__overlay-spinner"></div>
        <p class="jx-kyc-det__overlay-text">Cadastrando entregador na plataforma…</p>
      </div>
    }

    <section class="jx-kyc-det">
      @if (fila().length > 1) {
        <nav class="jx-kyc-fila" aria-label="Fila de cadastros">
          <h2 class="jx-kyc-fila__title">Fila ({{ fila().length }})</h2>
          <ul class="jx-kyc-fila__list">
            @for (f of fila(); track f.id) {
              <li>
                <a
                  class="jx-kyc-fila__item"
                  [class.jx-kyc-fila__item--on]="f.id === courierId()"
                  [routerLink]="['/equipe/entregadores', f.id]"
                  [attr.aria-current]="f.id === courierId() ? 'true' : null"
                >
                  <span class="jx-kyc-fila__name">{{ f.full_name }}</span>
                  <span class="jx-kyc-fila__sub">{{ f.vehicle_type }} · {{ pendentes(f) }} em análise</span>
                </a>
              </li>
            }
          </ul>
          <p class="jx-kyc-fila__keys">
            <kbd>J</kbd> <kbd>K</kbd> mudam de cadastro
          </p>
        </nav>
      }
      <header class="jx-kyc-det__head">
        <a class="jx-kyc-det__back" routerLink="/equipe/entregadores">← Entregadores</a>

        @if (courier(); as c) {
          <h1 class="jx-kyc-det__title">
            {{ c.full_name }} <span class="jx-kyc-det__id">{{ c.cpf_masked }}</span>
          </h1>
          <p class="jx-kyc-det__sub">
            Validação exigida: <b>{{ c.kyc_level }}</b> · {{ c.vehicle_type }}{{ c.vehicle_plate ? ' · ' + c.vehicle_plate : '' }} · {{ approvedLabel }}
          </p>
        } @else if (loading()) {
          <p>Carregando…</p>
        } @else {
          <p>Entregador não encontrado.</p>
        }
      </header>

      @if (items().length === 0 && !loading()) {
        <p class="jx-kyc-det__empty">Nenhum documento enviado ainda.</p>
      }

      @if (items().length > 0) {
        <div class="jx-kyc-det__filters">
          <label class="jx-kyc-det__filter">
            <span>Documento</span>
            <select [value]="filterKind()" (change)="filterKind.set($any($event.target).value)">
              <option value="all">Todos</option>
              @for (k of availableKinds(); track k) {
                <option [value]="k">{{ kindLabel(k) }}</option>
              }
            </select>
          </label>
          <label class="jx-kyc-det__filter">
            <span>Status</span>
            <select [value]="filterStatus()" (change)="filterStatus.set($any($event.target).value)">
              <option value="all">Todos</option>
              <option value="pending">Em análise</option>
              <option value="approved">Aprovado</option>
              <option value="rejected">Reprovado</option>
              <option value="pending_upload">Aguardando envio</option>
            </select>
          </label>
        </div>
      }

      @if (filteredItems().length === 0 && items().length > 0 && !loading()) {
        <p class="jx-kyc-det__empty">Nenhum documento com esse filtro.</p>
      }

      <div class="jx-kyc-det__items">
        @for (item of filteredItems(); track item.documentId) {
          <jx-kyc-review-row
            [title]="item.title"
            [status]="item.status"
            [meta]="item.meta"
            [thumbUrl]="item.thumbUrl"
            [thumbState]="item.thumbState"
            (decide)="onDecide(item, $event)"
            (openFull)="openLightbox(item)"
            (reloadThumb)="onReloadThumb(item)"
          />
        }
      </div>
    </section>

    @if (lightboxUrl()) {
      <div class="jx-lightbox" role="dialog" aria-modal="true" aria-label="Visualizar documento">
        <button type="button" class="jx-lightbox__fundo" aria-label="Fechar a visualização" (click)="closeLightbox()"></button>
        <div class="jx-lightbox__bar">
          <button type="button" class="jx-lightbox__btn" (click)="girar()">Girar</button>
          <button type="button" class="jx-lightbox__btn" (click)="zoomMais()" aria-label="Aumentar">+</button>
          <button type="button" class="jx-lightbox__btn" (click)="zoomMenos()" aria-label="Diminuir">−</button>
          <button type="button" class="jx-lightbox__btn" (click)="closeLightbox()">Fechar</button>
        </div>
        <img
          class="jx-lightbox__img"
          [src]="lightboxUrl()"
          [alt]="lightboxTitle()"
          [style.transform]="'rotate(' + rotacao() + 'deg) scale(' + zoom() + ')'"
        />
      </div>
    }
  `,
  styleUrl: './kyc-detalhe.page.scss',
})
export class EquipeKycDetalhePage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly svc = inject(EquipeKycService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly courierId = signal(0);
  /** Cadastros com documento aguardando revisão (fila do J/K). */
  protected readonly fila = signal<CourierListItem[]>([]);
  protected readonly rotacao = signal(0);
  protected readonly zoom = signal(1);

  protected readonly courier = signal<CourierDetail | null>(null);
  protected readonly items = signal<ReviewItem[]>([]);
  protected readonly loading = signal(true);
  protected readonly lightboxUrl = signal<string | null>(null);
  protected readonly lightboxTitle = signal('');
  /** true só quando esta aprovação é a última pendente — dispara o cadastro do
   * entregador na Safe2Pay no backend (pode levar alguns segundos). */
  protected readonly registeringOnPlatform = signal(false);

  protected readonly filterKind = signal<string>('all');
  protected readonly filterStatus = signal<string>('pending');

  protected readonly filteredItems = computed(() => {
    let list = this.items();
    const kind = this.filterKind();
    const status = this.filterStatus();
    if (kind !== 'all') list = list.filter(i => i.kind === kind);
    if (status !== 'all') list = list.filter(i => i.status === status);
    return list;
  });

  protected readonly availableKinds = computed(() => [...new Set(this.items().map(i => i.kind))]);

  ngOnInit(): void {
    // O Angular reaproveita a página quando só muda o :courierId (J/K), então
    // escutamos o parâmetro em vez de ler uma vez só.
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((pm) => {
      void this.carregar(Number(pm.get('courierId')));
    });
    void this.carregarFila();
  }

  protected pendentes(f: CourierListItem): number {
    return f.documents.filter((d) => d.status === 'pending').length;
  }

  private async carregarFila(): Promise<void> {
    try {
      const todos = await this.svc.listCouriers();
      this.fila.set(todos.filter((c) => c.status === 'pending_kyc'));
    } catch {
      this.fila.set([]);
    }
  }

  /** J = próximo cadastro da fila, K = anterior. Ignora digitação em campos. */
  @HostListener('document:keydown', ['$event'])
  protected onKey(ev: KeyboardEvent): void {
    const alvo = ev.target as HTMLElement | null;
    const tag = alvo?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || alvo?.isContentEditable) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === 'Escape' && this.lightboxUrl()) {
      this.closeLightbox();
      return;
    }
    const k = ev.key.toLowerCase();
    if (k !== 'j' && k !== 'k') return;
    const lista = this.fila();
    if (lista.length < 2) return;
    const i = lista.findIndex((c) => c.id === this.courierId());
    const prox = k === 'j' ? (i + 1) % lista.length : (i <= 0 ? lista.length - 1 : i - 1);
    ev.preventDefault();
    void this.router.navigate(['/equipe/entregadores', lista[prox].id]);
  }

  protected girar(): void { this.rotacao.update((r) => (r + 90) % 360); }
  protected zoomMais(): void { this.zoom.update((z) => Math.min(4, +(z + 0.25).toFixed(2))); }
  protected zoomMenos(): void { this.zoom.update((z) => Math.max(0.5, +(z - 0.25).toFixed(2))); }

  private async carregar(id: number): Promise<void> {
    this.courierId.set(id);
    this.loading.set(true);
    this.items.set([]);
    this.courier.set(null);
    const c = await this.svc.getCourier(id);
    this.courier.set(c);
    this.loading.set(false);
    if (!c) return;

    const reviewItems: ReviewItem[] = c.documents.map(d => ({
      documentId: d.id,
      kind: d.kind,
      title: KIND_LABELS[d.kind] ?? d.kind,
      status: d.status as ReviewStatus,
      meta: `${c.cpf_masked} · ${timeAgo(d.created_at)}`,
      thumbUrl: null,
      thumbState: 'loading' as const,
      rejectReason: d.reject_reason,
      rejectDetail: d.reject_detail,
    }));
    this.items.set(reviewItems);
    for (const item of reviewItems) this.loadThumb(item);
  }

  private async loadThumb(item: ReviewItem): Promise<void> {
    const url = await this.svc.viewUrl(this.courierId(), item.documentId);
    this.items.update(list =>
      list.map(i => i.documentId === item.documentId
        ? { ...i, thumbUrl: url, thumbState: url ? 'ready' as const : 'error' as const }
        : i
      )
    );
  }

  protected get approvedLabel(): string {
    const list = this.items();
    if (!list.length) return '';
    return `${list.filter(i => i.status === 'approved').length} de ${list.length} aprovados`;
  }

  protected async onDecide(item: ReviewItem, decision: ReviewDecision): Promise<void> {
    const next: ReviewStatus = decision.action === 'approve' ? 'approved' : 'rejected';
    // Se todos os OUTROS documentos já estão aprovados, esta aprovação é a que
    // ativa o entregador e dispara a criação da subconta na Safe2Pay.
    const isFinalApproval = decision.action === 'approve' && this.willActivateCourier(item);

    this.items.update(list => list.map(i => i.documentId === item.documentId ? { ...i, status: next } : i));

    if (isFinalApproval) this.registeringOnPlatform.set(true);
    const ok = await (decision.action === 'approve'
      ? this.svc.approve(this.courierId(), item.documentId)
      : this.svc.reject(this.courierId(), item.documentId, decision.reason ?? 'outro'));
    if (isFinalApproval) this.registeringOnPlatform.set(false);

    if (!ok) {
      this.items.update(list => list.map(i => i.documentId === item.documentId ? { ...i, status: item.status } : i));
    } else {
      const c = await this.svc.getCourier(this.courierId());
      if (c) this.courier.set(c);
    }
  }

  /** True se, ao aprovar `item`, todos os demais documentos já estarão aprovados. */
  private willActivateCourier(item: ReviewItem): boolean {
    return this.items().every(i => i.documentId === item.documentId || i.status === 'approved');
  }

  protected kindLabel(kind: string): string { return KIND_LABELS[kind] ?? kind; }

  protected openLightbox(item: ReviewItem): void {
    this.rotacao.set(0);
    this.zoom.set(1);
    if (item.thumbUrl) { this.lightboxUrl.set(item.thumbUrl); this.lightboxTitle.set(item.title); }
  }

  protected closeLightbox(): void { this.lightboxUrl.set(null); }

  protected async onReloadThumb(item: ReviewItem): Promise<void> {
    this.items.update(list => list.map(i => i.documentId === item.documentId ? { ...i, thumbState: 'loading' as const } : i));
    await this.loadThumb(item);
  }
}
