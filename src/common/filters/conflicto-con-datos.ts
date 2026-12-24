import { ConflictException } from '@nestjs/common';

/** Los únicos datos que un 409 puede exponer además de `error`. */
export interface DatosConflicto {
  id?: string;
  estado?: string;
  claveAcceso?: string;
}

/**
 * 409 que además entrega datos para actuar sobre el conflicto. El filtro de
 * excepciones los agrega a la respuesta junto a `error`.
 */
export class ConflictoConDatos extends ConflictException {
  constructor(
    mensaje: string,
    private readonly datos: DatosConflicto,
  ) {
    super(mensaje);
  }

  /** Copia campo por campo: nada más llega a la respuesta. */
  datosPublicos(): DatosConflicto {
    const { id, estado, claveAcceso } = this.datos;
    return { id, estado, claveAcceso };
  }
}
