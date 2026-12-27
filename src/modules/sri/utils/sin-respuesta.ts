import type { SriOperationResult } from '../interfaces';

/** No se sabe si el SRI recibió el comprobante: se guarda PENDIENTE. */
export const sinRespuestaDelSri = (
  claveAcceso: string,
  error: unknown,
): SriOperationResult => ({
  success: false,
  claveAcceso,
  estado: 'PENDIENTE',
  mensajes: [
    {
      identificador: 'SRI_TIMEOUT',
      mensaje: (error as Error).message,
      tipo: 'ERROR',
    },
  ],
});
