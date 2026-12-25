/** Una `referenciaExterna` reservada para esta emisión. */
export interface ReservaReferencia {
  id: string;
  /** Hash de los datos del pedido que la reservó. */
  hash: string;
  /** Lo que tenía antes de reutilizarla: se restaura si no se llega a enviar. */
  anterior?: { hash: string; claveAcceso: string };
}

/**
 * Lo que el servidor sabe de una emisión y no viaja en el cuerpo. Se serializa
 * con el trabajo de la cola.
 */
export interface ContextoEmision {
  /** Se guarda en `comprobantes.tipo_sistema_externo`. */
  porApiKey?: boolean;
  /** `emisor` no venía en el cuerpo: se completó con la configuración. */
  emisorCompletado?: boolean;
  reserva?: ReservaReferencia;
}

export const SISTEMA_API = 'API';
