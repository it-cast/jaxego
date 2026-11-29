import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TorreMapComponent, type MapaZona } from '../admin/torre/torre-map.component';
import { PlatformAdminService, type RedeArea } from './platform-admin.service';

function slug(nome: string): string {
  return nome
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function erroMsg(e: unknown, padrao: string): string {
  const d = (e as { error?: { detail?: unknown; message?: string } })?.error;
  if (typeof d?.detail === 'string') return d.detail;
  if (typeof d?.message === 'string') return d.message;
  return padrao;
}

/**
 * Rede de áreas (layout v4, Rede-Areas): wizard "nova área em preparação" em 5
 * passos, mapa com as áreas (cheio = no ar, vazado = em preparação), tabela com
 * números e saúde, repasse editável, e atalhos para planos, disputas e integração
 * Menu Certo. Dados de GET /v1/platform/rede (leitura cross-área auditada).
 */
@Component({
  selector: 'jx-plataforma-rede',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink, TorreMapComponent],
  template: `
    <section class="jx-rede">
      <header class="jx-rede__head">
        <h1 class="jx-rede__title">Rede de <em>áreas</em></h1>
        <span class="jx-rede__sp"></span>
        <a class="jx-bt" routerLink="/plataforma/planos">Planos e taxas</a>
        <a class="jx-bt" routerLink="/plataforma/admins">Administradores</a>
        <button type="button" class="jx-bt jx-bt--primario" (click)="criando.set(true)">Criar área</button>
      </header>

      @if (msg(); as m) {
        <p class="jx-rede__msg" [class.jx-rede__msg--err]="m.tom === 'err'" role="status">{{ m.texto }}</p>
      }

      @if (criando()) {
        <form class="jx-rede__card jx-rede__novo" (submit)="$event.preventDefault(); criar()">
          <label class="jx-rede__lbl" for="nova-nome">Nome da cidade</label>
          <input id="nova-nome" class="jx-rede__in" name="nome" [(ngModel)]="novoNome" required minlength="2" />
          <div class="jx-rede__row">
            <button type="submit" class="jx-bt jx-bt--primario" [disabled]="salvando() || novoNome.trim().length < 2">
              Criar em preparação
            </button>
            <button type="button" class="jx-bt" (click)="criando.set(false)">Cancelar</button>
          </div>
        </form>
      }

      @for (a of preparando(); track a.area_id) {
        <section class="jx-rede__card" [attr.aria-label]="'Área em preparação: ' + a.name">
          <div class="jx-rede__row">
            <h2 class="jx-rede__h2">Nova área em preparação: {{ a.name }}</h2>
            <span class="jx-rede__sp"></span>
            <span class="jx-rede__mu">passo {{ a.passo_atual }} de 5</span>
          </div>
          <ol class="jx-linha">
            @for (p of a.passos; track p.chave; let i = $index) {
              <li
                class="jx-linha__etapa"
                [class.jx-linha__etapa--feita]="p.feito"
                [class.jx-linha__etapa--atual]="!p.feito && i + 1 === a.passo_atual"
              >
                <span class="jx-linha__t">{{ p.titulo }}</span>
                <span class="jx-linha__d">{{ p.detalhe }}</span>
              </li>
            }
          </ol>
          <div class="jx-rede__row">
            @if (a.passos[2] && !a.passos[2].feito) {
              <a class="jx-bt" routerLink="/plataforma/admins">Convidar administrador da área</a>
            }
            @if (a.passo_atual === 5) {
              <button type="button" class="jx-bt jx-bt--primario" [disabled]="salvando()" (click)="abrir(a)">
                Abrir cadastros
              </button>
            }
          </div>
        </section>
      }

      <div class="jx-rede__mid">
        <div class="jx-rede__mapa">
          <jx-torre-map [zonas]="pinos()" ariaLabel="Mapa da rede: áreas no ar e em preparação" />
          <p class="jx-rede__legenda">Cheio: área no ar. Vazado: em preparação.</p>
        </div>

        <section class="jx-rede__card jx-rede__tabela" aria-label="Áreas">
          @if (carregando()) {
            <p class="jx-rede__mu">Carregando a rede…</p>
          } @else if (areas().length === 0) {
            <p class="jx-rede__mu">Nenhuma área ainda. Crie a primeira.</p>
          } @else {
            <div class="jx-rede__scroll">
              <table class="jx-rede__t">
                <thead>
                  <tr>
                    <th>Área</th><th>Situação</th><th>Administrador</th><th class="n">Lojas</th>
                    <th class="n">Entregadores</th><th class="n">Entregas, 30 dias</th><th>Repasse ao admin</th><th>Saúde</th>
                  </tr>
                </thead>
                <tbody>
                  @for (a of areas(); track a.area_id) {
                    <tr [class.jx-rede__off]="a.launch_status !== 'live'">
                      <td><strong>{{ a.name }}</strong></td>
                      <td>
                        <span class="jx-dot" [class.jx-dot--ok]="a.launch_status === 'live'"></span>
                        {{ a.launch_status === 'live' ? 'no ar' : 'em preparação' }}
                      </td>
                      <td>
                        {{ a.admin_nome ?? 'sem administrador' }}
                        @if (a.admin_convite_pendente) { <span class="jx-rede__mu">(convite pendente)</span> }
                      </td>
                      <td class="n">{{ a.lojas }}</td>
                      <td class="n">{{ a.entregadores }}</td>
                      <td class="n">{{ a.entregas_30d }}</td>
                      <td>
                        <label class="jx-sr" [for]="'rp-' + a.area_id">Repasse ao admin de {{ a.name }}, em porcentagem</label>
                        <input
                          class="jx-rede__in jx-rede__in--pct"
                          [id]="'rp-' + a.area_id"
                          type="number"
                          min="0"
                          max="100"
                          step="1"
                          inputmode="numeric"
                          [value]="a.repasse_pct ?? 20"
                          (change)="salvarRepasse(a, $any($event.target).value)"
                        />
                        <span class="jx-rede__mu">%</span>
                      </td>
                      <td>
                        @if (a.launch_status !== 'live') {
                          <span class="jx-rede__mu">passo {{ a.passo_atual }} de 5</span>
                        } @else if (a.saude.length === 0) {
                          <span class="jx-dot jx-dot--ok"></span> tudo certo
                        } @else {
                          @for (s of a.saude; track s) {
                            <div><span class="jx-dot jx-dot--aviso"></span> {{ s }}</div>
                          }
                        }
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            <p class="jx-rede__mu jx-rede__nota">
              Saúde junta cobertura das zonas, disputas no prazo e fila de cadastros.
            </p>
          }
        </section>
      </div>

      <div class="jx-rede__cards">
        <div class="jx-rede__card">
          <h2 class="jx-rede__h3">Planos das lojas</h2>
          <p class="jx-rede__mu">Preços e taxas valem para todas as áreas.</p>
          <a routerLink="/plataforma/planos">Editar planos</a>
        </div>
        <div class="jx-rede__card">
          <h2 class="jx-rede__h3">Recursos de disputa</h2>
          <p class="jx-rede__mu">Suspensões e recursos que chegam à plataforma.</p>
          <a routerLink="/plataforma/disputas">Ver recursos</a>
        </div>
        <div class="jx-rede__card">
          <h2 class="jx-rede__h3">Integração Menu Certo</h2>
          @if (integracao(); as i) {
            <p class="jx-rede__mu">
              <span class="jx-dot" [class.jx-dot--ok]="i.ok" [class.jx-dot--aviso]="!i.ok"></span>
              {{ i.texto }}
            </p>
          } @else {
            <p class="jx-rede__mu">Sem entregas de webhook nos últimos 30 dias.</p>
          }
        </div>
      </div>
    </section>
  `,
  styles: [
    `
      .jx-rede { max-width: 1280px; margin: 0 auto; display: flex; flex-direction: column; gap: var(--jx-space-4); }
      .jx-rede__head, .jx-rede__row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jx-space-3); }
      .jx-rede__sp { flex: 1; }
      .jx-rede__title { margin: 0; font-family: var(--jx-font-display); font-size: var(--jx-text-2xl); font-weight: var(--jx-weight-bold); color: var(--text); }
      .jx-rede__title em { font-family: var(--jx-font-serif-accent); font-style: italic; color: var(--brand); }
      .jx-rede__h2 { margin: 0; font-size: var(--jx-text-lg); font-weight: var(--jx-weight-bold); color: var(--text); }
      .jx-rede__h3 { margin: 0; font-size: var(--jx-text-base); font-weight: var(--jx-weight-bold); color: var(--text); }
      .jx-rede__mu { color: var(--text-muted); font-size: var(--jx-text-sm); margin: 0; }
      .jx-rede__msg { margin: 0; padding: var(--jx-space-3) var(--jx-space-4); border-radius: var(--jx-radius-lg); background: var(--brand-wash); color: var(--text); font-weight: var(--jx-weight-semibold); }
      .jx-rede__msg--err { background: var(--error-wash); color: var(--error); }
      .jx-rede__card { display: flex; flex-direction: column; gap: var(--jx-space-3); padding: var(--jx-space-4); background: var(--surface-elevated); border: 1px solid var(--border); border-radius: var(--jx-radius-lg); }
      .jx-rede__novo { max-width: 460px; }
      .jx-rede__lbl { font-size: var(--jx-text-xs); font-weight: var(--jx-weight-semibold); color: var(--text-muted); }
      .jx-rede__in { min-height: 44px; padding: 0 var(--jx-space-3); border: 1px solid var(--border-strong, var(--border)); border-radius: var(--jx-radius-md); background: var(--surface); color: var(--text); font: inherit; }
      .jx-rede__in--pct { width: 80px; font-family: var(--jx-font-mono); }
      .jx-rede__mid { display: flex; flex-wrap: wrap; gap: var(--jx-space-4); }
      .jx-rede__mapa { position: relative; flex: 1 1 360px; min-height: 400px; }
      .jx-rede__legenda { position: absolute; left: var(--jx-space-3); top: var(--jx-space-3); margin: 0; padding: var(--jx-space-2) var(--jx-space-3); background: var(--surface-elevated); border: 1px solid var(--border); border-radius: var(--jx-radius-md); font-size: var(--jx-text-xs); z-index: 500; }
      .jx-rede__tabela { flex: 2 1 560px; min-width: 0; align-self: flex-start; }
      .jx-rede__scroll { overflow-x: auto; }
      .jx-rede__t { width: 100%; border-collapse: collapse; font-size: var(--jx-text-sm); }
      .jx-rede__t th { text-align: left; padding: var(--jx-space-2) var(--jx-space-3); color: var(--text-muted); border-bottom: 1px solid var(--border); font-weight: var(--jx-weight-semibold); }
      .jx-rede__t td { padding: var(--jx-space-3); border-bottom: 1px solid var(--border); vertical-align: top; }
      .jx-rede__t .n { text-align: right; font-family: var(--jx-font-mono); font-variant-numeric: tabular-nums; }
      .jx-rede__off td { color: var(--text-muted); }
      .jx-rede__nota { padding-top: var(--jx-space-2); }
      .jx-rede__cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr)); gap: var(--jx-space-4); }
      .jx-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 6px; background: var(--text-subtle); border: 1px solid var(--text-subtle); }
      .jx-dot--ok { background: var(--success); border-color: var(--success); }
      .jx-dot--aviso { background: var(--warning); border-color: var(--warning); }
      .jx-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
      .jx-bt { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 var(--jx-space-4); border-radius: var(--jx-radius-md); border: 1px solid var(--border-strong, var(--border)); background: var(--surface); color: var(--text); font: inherit; font-weight: var(--jx-weight-semibold); text-decoration: none; cursor: pointer; }
      .jx-bt:focus-visible, .jx-rede__in:focus-visible { outline: none; box-shadow: var(--focus-ring); }
      .jx-bt:disabled { opacity: 0.5; cursor: not-allowed; }
      .jx-bt--primario { background: var(--brand); border-color: var(--brand); color: var(--brand-contrast); }
      .jx-linha { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; }
      .jx-linha__etapa { flex: 1 1 140px; position: relative; padding: var(--jx-space-3) var(--jx-space-2) 0 0; border-top: 3px solid var(--border); display: flex; flex-direction: column; gap: 2px; font-size: var(--jx-text-xs); color: var(--text-muted); }
      .jx-linha__etapa::before { content: ''; position: absolute; top: -8px; left: 0; width: 13px; height: 13px; border-radius: 50%; background: var(--surface); border: 3px solid var(--text-subtle); box-sizing: border-box; }
      .jx-linha__etapa--feita { border-top-color: var(--text); color: var(--text); }
      .jx-linha__etapa--feita::before { background: var(--text); border-color: var(--text); }
      .jx-linha__etapa--atual::before { border-color: var(--brand); box-shadow: 0 0 0 4px var(--brand-wash); }
      .jx-linha__t { font-weight: var(--jx-weight-bold); font-size: var(--jx-text-sm); }
    `,
  ],
})
export class PlataformaRedePage implements OnInit {
  private readonly svc = inject(PlatformAdminService);

  protected readonly areas = signal<RedeArea[]>([]);
  protected readonly carregando = signal(true);
  protected readonly criando = signal(false);
  protected readonly salvando = signal(false);
  protected readonly msg = signal<{ texto: string; tom: 'ok' | 'err' } | null>(null);
  protected novoNome = '';

  protected readonly preparando = computed(() => this.areas().filter((a) => a.launch_status === 'preparing'));

  /** Cada área vira um pino (quadradinho com rótulo) no mapa da rede. */
  protected readonly pinos = computed<MapaZona[]>(() =>
    this.areas()
      .filter((a) => a.centro)
      .map((a) => {
        const [lat, lng] = a.centro as [number, number];
        const d = 0.004;
        return {
          id: a.area_id,
          nome: a.name,
          rotulo: `${a.name}, ${a.launch_status === 'live' ? 'no ar' : 'em preparação'}`,
          alerta: a.launch_status !== 'live',
          selecionada: a.launch_status === 'live',
          boundary: {
            type: 'Polygon',
            coordinates: [[[lng - d, lat - d], [lng + d, lat - d], [lng + d, lat + d], [lng - d, lat + d], [lng - d, lat - d]]],
          },
        };
      }),
  );

  /** Integração Menu Certo: lê o que já existe em webhooks (entregues e última falha). */
  protected readonly integracao = computed(() => {
    const ok = this.areas().reduce((s, a) => s + a.webhook_entregues_30d, 0);
    const falhas = this.areas()
      .map((a) => a.webhook_ultima_falha)
      .filter((f): f is string => !!f)
      .sort();
    if (ok === 0 && falhas.length === 0) return null;
    const ultima = falhas.length ? falhas[falhas.length - 1] : null;
    const dias = ultima ? Math.max(0, Math.floor((Date.now() - new Date(ultima).getTime()) / 86_400_000)) : null;
    return {
      ok: dias === null || dias > 1,
      texto:
        dias === null
          ? `${ok} webhooks entregues em 30 dias, sem falhas`
          : `${ok} webhooks entregues em 30 dias, última falha ${dias === 0 ? 'hoje' : 'há ' + dias + (dias === 1 ? ' dia' : ' dias')}`,
    };
  });

  async ngOnInit(): Promise<void> {
    await this.carregar();
  }

  private async carregar(): Promise<void> {
    try {
      this.areas.set(await this.svc.rede());
    } catch {
      this.msg.set({ texto: 'Não foi possível carregar a rede de áreas.', tom: 'err' });
    } finally {
      this.carregando.set(false);
    }
  }

  protected async criar(): Promise<void> {
    const nome = this.novoNome.trim();
    if (nome.length < 2) return;
    this.salvando.set(true);
    try {
      await this.svc.createAreaEmPreparacao({ codename: slug(nome), name: nome });
      this.novoNome = '';
      this.criando.set(false);
      this.msg.set({ texto: `Área ${nome} criada em preparação. Siga os 5 passos para abrir.`, tom: 'ok' });
      await this.carregar();
    } catch (e) {
      this.msg.set({ texto: erroMsg(e, 'Não foi possível criar a área.'), tom: 'err' });
    } finally {
      this.salvando.set(false);
    }
  }

  protected async abrir(a: RedeArea): Promise<void> {
    this.salvando.set(true);
    try {
      await this.svc.abrirArea(a.area_id);
      this.msg.set({ texto: `${a.name} está no ar.`, tom: 'ok' });
      await this.carregar();
    } catch (e) {
      this.msg.set({ texto: erroMsg(e, 'Não foi possível abrir a área.'), tom: 'err' });
    } finally {
      this.salvando.set(false);
    }
  }

  protected async salvarRepasse(a: RedeArea, valor: string): Promise<void> {
    const pct = Number(valor);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      this.msg.set({ texto: 'O repasse deve ficar entre 0 e 100.', tom: 'err' });
      return;
    }
    try {
      await this.svc.setRevenueShare(a.area_id, pct);
      this.msg.set({ texto: `Repasse de ${a.name} agora é ${pct}%.`, tom: 'ok' });
      await this.carregar();
    } catch (e) {
      this.msg.set({ texto: erroMsg(e, 'Não foi possível salvar o repasse.'), tom: 'err' });
    }
  }
}
