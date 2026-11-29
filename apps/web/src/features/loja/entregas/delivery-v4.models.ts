import type { DeliveryListItem } from '@jaxego/shared/models/delivery.models';

/**
 * Campos que o GET /v1/deliveries/{id} passa a trazer no layout v4 (frente D:
 * despacho/rastreio). Todos opcionais: o front funciona sem eles e mostra o
 * recurso quando o backend começar a mandar.
 */
export interface CourierPosition {
  lat: number;
  lng: number;
  updated_at: string;
}

export interface DeliveryDetailV4 extends DeliveryListItem {
  /** Código de 4 dígitos que o cliente diz ao entregador (comprovação por código). */
  confirmation_code?: string | null;
  /** Minutos até chegar ao destino, quando o entregador está a caminho. */
  eta_minutes?: number | null;
  courier_position?: CourierPosition | null;
}

/** Comprovação no layout v4: foto, código do cliente ou um dos dois. */
export type ProofMethodV4 = 'photo' | 'code' | 'photo_or_code';

/** Estados em que a entrega ainda está andando (fila do balcão). */
export const EM_ANDAMENTO = new Set(['CRIADA', 'SEM_RESPOSTA', 'ACEITA', 'COLETADA']);

/** Rótulo curto do estado, no vocabulário do balcão. */
export const ESTADO_CURTO: Record<string, string> = {
  AGENDADA: 'agendada',
  AGUARDANDO_PAGAMENTO: 'aguardando Pix',
  CRIADA: 'procurando entregador',
  SEM_RESPOSTA: 'sem resposta',
  ACEITA: 'aceita',
  COLETADA: 'coletada, a caminho',
  ENTREGUE: 'entregue',
  RECUSADA_NO_DESTINO: 'recusada no destino',
  CANCELADA: 'cancelada',
  FINALIZADA: 'finalizada',
};

/** Classe de cor do ponto de estado (wireframe .s.a/.s.c/.s.e/.s.x). */
export function estadoDot(state: string): string {
  switch (state) {
    case 'ACEITA':
      return 'aceita';
    case 'COLETADA':
      return 'coletada';
    case 'ENTREGUE':
    case 'FINALIZADA':
      return 'entregue';
    case 'CANCELADA':
    case 'RECUSADA_NO_DESTINO':
    case 'SEM_RESPOSTA':
      return 'cancelada';
    case 'AGENDADA':
      return 'agendada';
    default:
      return 'criada';
  }
}
