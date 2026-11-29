import { Routes } from '@angular/router';
import { authGuard } from '@jaxego/core/auth/auth.guard';

/**
 * Route groups by surface. apps/web monta as superfícies web (loja + admin +
 * plataforma + auth + tracking público). O entregador (mobile) vive em apps/app.
 */

/** Login (public) — uma rota por perfil; cada uma autentica no seu endpoint. */
export const authRoutes: Routes = [
  {
    path: 'entrar',
    data: { profile: 'loja' },
    loadComponent: () =>
      import('@jaxego/shared/features/auth/login.page').then((m) => m.LoginPage),
  },
  {
    path: 'equipe/entrar',
    data: { profile: 'equipe' },
    loadComponent: () =>
      import('@jaxego/shared/features/auth/login.page').then((m) => m.LoginPage),
  },
  {
    path: 'admin/entrar',
    data: { profile: 'admin' },
    loadComponent: () =>
      import('@jaxego/shared/features/auth/login.page').then((m) => m.LoginPage),
  },
  // Esqueci minha senha — uma por perfil (o admin da plataforma usa TOTP e fica de fora).
  {
    path: 'esqueci-senha',
    data: { profile: 'loja' },
    title: 'Esqueci minha senha · Jaxegô',
    loadComponent: () =>
      import('@jaxego/shared/features/auth/esqueci-senha.page').then((m) => m.EsqueciSenhaPage),
  },
  {
    path: 'equipe/esqueci-senha',
    data: { profile: 'equipe' },
    title: 'Esqueci minha senha · Jaxegô',
    loadComponent: () =>
      import('@jaxego/shared/features/auth/esqueci-senha.page').then((m) => m.EsqueciSenhaPage),
  },
  {
    path: 'admin/esqueci-senha',
    data: { profile: 'admin' },
    title: 'Esqueci minha senha · Jaxegô',
    loadComponent: () =>
      import('@jaxego/shared/features/auth/esqueci-senha.page').then((m) => m.EsqueciSenhaPage),
  },
  {
    path: 'plataforma/entrar',
    data: { profile: 'plataforma' },
    loadComponent: () =>
      import('@jaxego/shared/features/auth/login.page').then((m) => m.LoginPage),
  },
];

/** Loja (web) surface + public store onboarding. */
export const lojaRoutes: Routes = [
  {
    path: 'loja/aguardando-pagamento',
    loadComponent: () =>
      import('../features/loja/cadastro/aguardando-pagamento.page').then(
        (m) => m.AguardandoPagamentoPage
      ),
  },
  {
    path: 'loja/cadastro/sucesso',
    loadComponent: () =>
      import('../features/loja/cadastro/cadastro-sucesso.page').then(
        (m) => m.CadastroSucessoPage
      ),
  },
  {
    path: 'loja/cadastro',
    loadComponent: () =>
      import('../features/loja/cadastro/cadastro.page').then(
        (m) => m.CadastroLojaPage
      ),
  },
  {
    path: 'loja',
    canActivate: [authGuard],
    loadComponent: () =>
      import('../layouts/loja-shell.component').then((m) => m.LojaShellComponent),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'painel' },
      {
        path: 'plano',
        loadComponent: () =>
          import('../features/loja/plano/plano.page').then((m) => m.PlanoPage),
      },
      {
        path: 'config',
        loadComponent: () =>
          import('../features/loja/config/config.page').then((m) => m.LojaConfigPage),
      },
      {
        path: 'inicio',
        loadComponent: () =>
          import('../features/loja/inicio.page').then((m) => m.LojaInicioPage),
      },
      {
        path: 'painel',
        loadComponent: () =>
          import('../features/loja/dashboard/dashboard.page').then((m) => m.LojaDashboardPage),
      },
      {
        // Layout v4: "Chamar" tem item próprio no trilho (entregas/nova segue valendo).
        path: 'chamar',
        title: 'Chamar entregador · Jaxegô',
        loadComponent: () =>
          import('../features/loja/entregas/nova-entrega.page').then((m) => m.NovaEntregaPage),
      },
      {
        path: 'entregas/nova',
        loadComponent: () =>
          import('../features/loja/entregas/nova-entrega.page').then((m) => m.NovaEntregaPage),
      },
      {
        path: 'entregas',
        loadComponent: () =>
          import('../features/loja/entregas/entregas-list.page').then((m) => m.EntregasListPage),
      },
      {
        path: 'entregas/:id',
        loadComponent: () =>
          import('../features/loja/entrega-detalhe/entrega-detalhe.page').then(
            (m) => m.EntregaDetalhePage,
          ),
      },
      {
        path: 'favoritos',
        loadComponent: () =>
          import('../features/loja/favoritos/favoritos.page').then((m) => m.FavoritosPage),
      },
      {
        path: 'financeiro',
        title: 'Financeiro · Jaxegô',
        loadComponent: () =>
          import('../features/loja/financeiro/financeiro.page').then((m) => m.LojaFinanceiroPage),
      },
      {
        path: 'faturas',
        loadComponent: () =>
          import('../features/loja/financeiro/fatura.page').then(
            (m) => m.LojaFaturaPage,
          ),
      },
      {
        path: 'saldo',
        loadComponent: () =>
          import('../features/loja/financeiro/saldo.page').then(
            (m) => m.LojaSaldoPage,
          ),
      },
      {
        path: 'entregas/:id/recibo',
        loadComponent: () =>
          import('../features/loja/financeiro/recibo.page').then(
            (m) => m.LojaReciboPage,
          ),
      },
    ],
  },
];

/** Admin da área surface. */
export const adminRoutes: Routes = [
  {
    path: 'admin',
    canActivate: [authGuard],
    loadComponent: () =>
      import('../layouts/admin-shell.component').then(
        (m) => m.AdminShellComponent
      ),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'torre' },
      { path: 'inicio', pathMatch: 'full', redirectTo: 'torre' },
      {
        path: 'torre',
        title: 'Torre de controle · Jaxegô',
        loadComponent: () =>
          import('../features/admin/torre/torre.page').then((m) => m.AdminTorrePage),
      },
      {
        path: 'pessoas',
        title: 'Pessoas e disputas · Jaxegô',
        loadComponent: () =>
          import('../features/admin/pessoas/pessoas.page').then((m) => m.AdminPessoasPage),
      },
      {
        path: 'entregas',
        title: 'Entregas · Jaxegô',
        loadComponent: () =>
          import('../features/admin/entregas/entregas.page').then((m) => m.AdminEntregasPage),
      },
      {
        path: 'config',
        loadComponent: () =>
          import('../features/admin/area-config/area-config.page').then(
            (m) => m.AreaConfigPage
          ),
      },
      {
        path: 'zonas',
        title: 'Zonas e pisos · Jaxegô',
        loadComponent: () =>
          import('../features/admin/zonas/zonas-pisos.page').then(
            (m) => m.AdminZonasPisosPage
          ),
      },
      {
        path: 'zonas/editar',
        title: 'Desenhar zonas · Jaxegô',
        loadComponent: () =>
          import('../features/admin/zonas/zonas.page').then(
            (m) => m.ZonasPage
          ),
      },
      {
        path: 'bairros',
        loadComponent: () =>
          import('../features/admin/neighborhoods/neighborhoods.page').then(
            (m) => m.NeighborhoodsPage
          ),
      },
      {
        path: 'lojas',
        loadComponent: () =>
          import('../features/admin/lojas/lojas-list.page').then(
            (m) => m.AdminLojasPage
          ),
      },
      {
        path: 'api-keys',
        loadComponent: () =>
          import('../features/admin/api-keys/api-keys.page').then(
            (m) => m.AdminApiKeysPage
          ),
      },
      {
        path: 'rastro',
        loadComponent: () =>
          import('../features/admin/rastro/rastro.page').then((m) => m.AdminRastroPage),
      },
      {
        path: 'disputas',
        loadComponent: () =>
          import('../features/admin/governanca/disputas.page').then(
            (m) => m.AdminGovernancaDisputasPage
          ),
      },
      {
        path: 'equipes',
        loadComponent: () =>
          import('../features/admin/equipes/equipes.page').then(
            (m) => m.AdminEquipesPage
          ),
      },
    ],
  },
];

/** Admin da plataforma (super-admin) surface. Ships in the admin app. */
export const plataformaRoutes: Routes = [
  // TOTP enrollment gate (Correção #018): shown when admin_plataforma hasn't enrolled
  // yet. Auth-guarded but NOT inside the shell so the enrollment page é acessível
  // antes do TOTP estar configurado.
  {
    path: 'plataforma/totp-setup',
    canActivate: [authGuard],
    loadComponent: () =>
      import('../features/auth/totp-setup.page').then((m) => m.TotpSetupPage),
  },
  // Phase 13 (D-06): platform-admin shell (telas 23-25). Lazy, auth-guarded; the
  // backend enforces require_platform_admin + TOTP (ADR-005) on every endpoint.
  {
    path: 'plataforma',
    canActivate: [authGuard],
    loadComponent: () =>
      import('../layouts/plataforma-shell.component').then(
        (m) => m.PlataformaShellComponent,
      ),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'rede' },
      {
        path: 'rede',
        title: 'Rede de áreas · Jaxegô',
        loadComponent: () =>
          import('../features/admin-plataforma/rede.page').then((m) => m.PlataformaRedePage),
      },
      {
        path: 'visao-geral',
        loadComponent: () =>
          import('../features/admin-plataforma/visao-geral.page').then(
            (m) => m.PlataformaVisaoGeralPage,
          ),
      },
      {
        path: 'areas',
        loadComponent: () =>
          import('../features/admin-plataforma/areas.page').then(
            (m) => m.PlataformaAreasPage,
          ),
      },
      {
        path: 'pessoas',
        loadComponent: () =>
          import('../features/admin-plataforma/pessoas.page').then(
            (m) => m.PlataformaPessoasPage,
          ),
      },
      {
        path: 'planos',
        loadComponent: () =>
          import('../features/admin-plataforma/planos.page').then(
            (m) => m.PlataformaPlanosPage,
          ),
      },
      {
        path: 'admins',
        loadComponent: () =>
          import('../features/admin-plataforma/admins.page').then(
            (m) => m.PlataformaAdminsPage,
          ),
      },
      {
        path: 'disputas',
        loadComponent: () =>
          import('../features/admin-plataforma/disputas.page').then(
            (m) => m.PlataformaDisputasPage,
          ),
      },
    ],
  },
];

/** Public tracking (token-only, no guard). */
export const publicRoutes: Routes = [
  {
    path: 'termos',
    data: { tipo: 'termos' },
    title: 'Termos de Uso · Jaxegô',
    loadComponent: () => import('@jaxego/shared/features/legal/legal.page').then((m) => m.LegalPage),
  },
  {
    path: 'privacidade',
    data: { tipo: 'privacidade' },
    title: 'Política de Privacidade · Jaxegô',
    loadComponent: () => import('@jaxego/shared/features/legal/legal.page').then((m) => m.LegalPage),
  },
  {
    path: 'r/:token',
    loadComponent: () =>
      import('@jaxego/shared/features/public-tracking/public-tracking.page').then(
        (m) => m.PublicTrackingPage,
      ),
  },
];

/** Admin da equipe (responsável) surface. */
export const equipeRoutes: Routes = [
  {
    path: 'equipe',
    canActivate: [authGuard],
    loadComponent: () =>
      import('../layouts/equipe-shell.component').then(
        (m) => m.EquipeShellComponent
      ),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'painel' },
      {
        path: 'painel',
        loadComponent: () =>
          import('../features/equipe/dashboard.page').then((m) => m.EquipeDashboardPage),
      },
      {
        path: 'entregadores',
        loadComponent: () =>
          import('../features/equipe/entregadores.page').then((m) => m.EquipeEntregadoresPage),
      },
      {
        path: 'entregadores/:courierId',
        loadComponent: () =>
          import('../features/equipe/kyc-detalhe.page').then((m) => m.EquipeKycDetalhePage),
      },
      {
        path: 'entregas',
        loadComponent: () =>
          import('../features/equipe/entregas.page').then((m) => m.EquipeEntregasPage),
      },
      {
        path: 'zonas',
        loadComponent: () =>
          import('../features/equipe/zonas.page').then((m) => m.EquipeZonasPage),
      },
    ],
  },
];

/** Wildcard → 404. Always last. */
export const notFoundRoute: Routes = [
  {
    path: '**',
    loadComponent: () =>
      import('@jaxego/shared/not-found.page').then((m) => m.NotFoundPage),
  },
];

const redirectToLogin: Routes = [{ path: '', pathMatch: 'full', redirectTo: 'entrar' }];

/** Landing pública na raiz ("/"): apresenta o Jaxegô e leva ao cadastro e ao login. */
const landingRoute: Routes = [
  {
    path: '',
    pathMatch: 'full',
    title: 'Jaxegô · Entregador rapidinho na sua cidade',
    loadComponent: () => import('../features/publico/landing.page').then((m) => m.LandingPage),
  },
];

/** Combined web route map — o build `web` guarda-chuva (loja + admin + plataforma). */
export const routes: Routes = [
  ...landingRoute,
  ...authRoutes,
  ...lojaRoutes,
  ...adminRoutes,
  ...plataformaRoutes,
  ...equipeRoutes,
  ...publicRoutes,
  ...notFoundRoute,
];

/** Per-app route maps (build físico separado por superfície web). */
export const lojaAppRoutes: Routes = [
  ...landingRoute,
  ...authRoutes,
  ...lojaRoutes,
  ...publicRoutes,
  ...notFoundRoute,
];

export const adminAppRoutes: Routes = [
  ...redirectToLogin,
  ...authRoutes,
  ...adminRoutes,
  ...plataformaRoutes,
  ...publicRoutes,
  ...notFoundRoute,
];
