import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { SriOperationResult } from '../interfaces';

const RECHAZOS = ['RECHAZADO', 'DEVUELTA', 'NO AUTORIZADO'];

/**
 * Avisa a webhooks y tiempo real cómo terminó una emisión o un reintento. Llamar después de
 * guardar el comprobante. Mientras el SRI lo procesa no hay nada que avisar.
 */
export function avisarResultadoSri(
  eventEmitter: EventEmitter2,
  comprobante: {
    emisorId: string;
    claveAcceso: string;
    tipoComprobante: string;
    secuencial: string;
    /** Solo las retenciones los envían. */
    emisorRuc?: string;
    timestamp?: Date;
  },
  resultado: SriOperationResult,
): void {
  const { secuencial, ...identidad } = comprobante;
  if (resultado.success || resultado.estado === 'AUTORIZADO') {
    eventEmitter.emit('comprobante.autorizado', {
      ...identidad,
      secuencial,
      fechaAutorizacion: resultado.fechaAutorizacion,
      numeroAutorizacion: resultado.numeroAutorizacion,
    });
  } else if (RECHAZOS.includes(resultado.estado)) {
    eventEmitter.emit('comprobante.rechazado', {
      ...identidad,
      estado: resultado.estado,
      mensajes: resultado.mensajes,
    });
  }
}
