import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { TipoComprobante } from '../constants';
import type { SriOperationResult } from '../interfaces';

const RECHAZOS = ['RECHAZADO', 'DEVUELTA', 'NO AUTORIZADO'];

/**
 * Avisa a webhooks y tiempo real cómo terminó una emisión. Llamar después de
 * guardar el comprobante. Mientras el SRI lo procesa no hay nada que avisar.
 */
export function avisarResultadoSri(
  eventEmitter: EventEmitter2,
  comprobante: {
    emisorId: string;
    claveAcceso: string;
    tipoComprobante: TipoComprobante;
    secuencial: string;
  },
  resultado: SriOperationResult,
): void {
  const { emisorId, claveAcceso, tipoComprobante, secuencial } = comprobante;
  if (resultado.success || resultado.estado === 'AUTORIZADO') {
    eventEmitter.emit('comprobante.autorizado', {
      emisorId,
      claveAcceso,
      tipoComprobante,
      secuencial,
      fechaAutorizacion: resultado.fechaAutorizacion,
      numeroAutorizacion: resultado.numeroAutorizacion,
    });
  } else if (RECHAZOS.includes(resultado.estado)) {
    eventEmitter.emit('comprobante.rechazado', {
      emisorId,
      claveAcceso,
      tipoComprobante,
      estado: resultado.estado,
      mensajes: resultado.mensajes,
    });
  }
}
