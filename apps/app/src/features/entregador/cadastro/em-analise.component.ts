import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { AuthService } from '@jaxego/core/auth/auth.service';
import { EntregadorService, type CourierDocumentItem } from '../entregador.service';

/**
 * Em análise (wireframe v4 E-Analise): a linha do que já foi recebido, aprovado, o que
 * precisa de outra foto, e "Adiante enquanto espera" (escolher zonas e preços). Sem festa.
 * Quando o entregador ainda não está logado, mostra só a linha genérica e o botão de entrar.
 */
@Component({
  selector: 'jx-entregador-em-analise',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonContent, RouterLink],
  template: `
    <ion-content>
      <main class="v4-screen">
        <h1 class="v4-h1">Cadastro enviado. Agora é com a gente.</h1>
        <span class="v4-muted">A análise leva até 48 horas. Avisamos por notificação e por WhatsApp.</span>

        @if (meiPending) {
          <p class="v4-note v4-note--warn v4-sm" role="status">
            Você ainda não tem MEI ativo. Pode entregar recebendo direto da loja. Para receber pela plataforma, regularize seu MEI.
          </p>
        }

        <ol class="v4-vline" aria-label="Andamento da análise">
          <li class="is-done"><span class="v4-title">Dados recebidos</span></li>
          @for (d of docs(); track d.id) {
            <li [class.is-done]="d.status === 'approved'" [class.is-now]="d.status === 'rejected'">
              <span class="v4-title">{{ label(d) }}</span>
              @if (d.status === 'rejected') {
                <span class="v4-sm v4-muted">{{ d.reject_detail ?? 'Precisa de outra foto. Envie com mais luz.' }}</span>
                <a class="v4-btn v4-btn--primary" routerLink="/entregador/perfil/documentacao">Reenviar foto</a>
              }
            </li>
          }
          <li><span class="v4-muted">Conta liberada para ficar online</span></li>
        </ol>

        <div class="v4-card">
          <span class="v4-title">Adiante enquanto espera</span>
          <span class="v4-sm v4-muted">Defina onde você atende e quanto cobra. Quando a conta for liberada, é só ficar online.</span>
          @if (loggedIn()) {
            <a class="v4-btn" routerLink="/entregador/cobertura">Escolher zonas e preços</a>
          } @else {
            <a class="v4-btn" routerLink="/entrar">Entrar para escolher zonas e preços</a>
          }
        </div>

        <span class="v4-spacer"></span>
        <a class="v4-btn v4-btn--ghost" routerLink="/entrar">Sair</a>
      </main>
    </ion-content>
  `,
})
export class EntregadorEmAnalisePage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly auth = inject(AuthService);
  private readonly svc = inject(EntregadorService);

  protected readonly docs = signal<CourierDocumentItem[]>([]);
  protected readonly loggedIn = signal(false);

  protected get meiPending(): boolean {
    return this.route.snapshot.queryParamMap.get('mei_pending') === '1';
  }

  async ngOnInit(): Promise<void> {
    const id = this.auth.me()?.courier_id;
    if (!id) return;
    this.loggedIn.set(true);
    const p = await this.svc.profile(id);
    this.docs.set(p?.documents ?? []);
  }

  protected label(d: CourierDocumentItem): string {
    const n = { selfie: 'Selfie', cnh: 'CNH', crlv: 'Documento da moto', mei: 'MEI', antecedentes: 'Antecedentes' }[d.kind] ?? d.kind;
    if (d.status === 'approved') return `${n} aprovada`;
    if (d.status === 'rejected') return `${n} precisa de outra foto`;
    return `${n}, na fila`;
  }
}
