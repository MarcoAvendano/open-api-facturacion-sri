import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { ConflictoConDatos } from '../../../common/filters/conflicto-con-datos';
import type { ComprobantesSelect } from '../../../database/schema';
import type { Ambiente, TipoComprobante } from '../constants';
import type { ReservaReferencia } from '../interfaces/contexto-emision';
import { SriBaseService } from '../services/sri-base.service';
import { SriRepositoryService } from '../services/sri-repository.service';
import { XmlStorageService } from '../services/xml-storage.service';
import {
  ReferenciasRepository,
  type ClaveReferencia,
} from './referencias.repository';

const OTROS_DATOS = 'La referencia externa ya se usó con otros datos';
const EN_CURSO =
  'La emisión con esta referencia está en curso o su resultado es incierto';

/** Con estos estados el pedido no llegó a tener comprobante: se puede repetir. */
const REUTILIZABLES = ['DEVUELTA', 'NO AUTORIZADO', 'RECHAZADO', 'ANULADO'];

export interface EmisionDuplicada {
  success: boolean;
  claveAcceso: string;
  estado: string;
  fechaAutorizacion?: string;
  numeroAutorizacion?: string;
  xmlAutorizado?: string;
  duplicado: true;
}

export interface PedidoEmision {
  emisor: { ruc: string };
  ambiente?: Ambiente;
  referenciaExterna?: string;
}

/** JSON con las claves ordenadas: el mismo pedido da siempre el mismo texto. */
const estable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(estable).join(',')}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const campos = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${JSON.stringify(k)}:${estable(v)}`);
  return `{${campos.join(',')}}`;
};

const enCurso = (claveAcceso?: string | null) =>
  new ConflictoConDatos(EN_CURSO, claveAcceso ? { claveAcceso } : {});

/**
 * Hace segura la repetición de un pedido con `referenciaExterna`: se reserva
 * antes de tomar un secuencial y la clave de acceso se guarda antes de
 * contactar al SRI. Ante la duda, nunca se vuelve a emitir.
 */
@Injectable()
export class ReferenciaExternaService {
  private readonly logger = new Logger(ReferenciaExternaService.name);

  constructor(
    private readonly repository: ReferenciasRepository,
    private readonly sriRepository: SriRepositoryService,
    private readonly xmlStorage: XmlStorageService,
    private readonly base: SriBaseService,
  ) {}

  /**
   * Devuelve la reserva para emitir, o el comprobante que ya se emitió. Sin
   * emisor activo no devuelve ninguno: la emisión falla antes de enviar.
   */
  async reservar(
    tipoComprobante: TipoComprobante,
    pedido: PedidoEmision,
    enCola: boolean,
    // `emisor` no venía en el cuerpo: se completó con la configuración
    emisorCompletado = false,
  ): Promise<{
    reserva?: ReservaReferencia;
    duplicado?: EmisionDuplicada;
  }> {
    const emisor = await this.sriRepository.findEmisorByRuc(pedido.emisor.ruc);
    if (!emisor) return {};

    const ambiente = pedido.ambiente || this.base.getDefaultAmbiente();
    const referencia = pedido.referenciaExterna!;
    const hash = createHash('sha256')
      .update(
        estable(
          JSON.parse(
            JSON.stringify({
              ...pedido,
              ambiente,
              referenciaExterna: undefined,
              // El hash es del cuerpo recibido: editar el emisor no lo cambia
              ...(emisorCompletado && { emisor: undefined }),
            }),
          ),
        ),
      )
      .digest('hex');
    const clave: ClaveReferencia = {
      emisor_id: emisor.id,
      ambiente,
      tipo_comprobante: tipoComprobante,
      referencia,
    };

    // Otra petición puede liberar la fila entre el alta y la lectura
    for (;;) {
      const id = await this.repository.insertar({
        ...clave,
        hash,
        en_cola: enCola,
      });
      if (id) return { reserva: { id, hash } };

      const resultado = await this.repository.transaction(async (tx) => {
        const actual = await this.repository.bloquear(clave, tx);
        if (!actual) return null;
        const reserva: ReservaReferencia = { id: actual.id, hash };
        const tomar = async () => {
          await this.repository.cambiar(
            actual.id,
            { hash, clave_acceso: null, en_cola: enCola },
            tx,
          );
          return { reserva };
        };

        if (!actual.clave_acceso) {
          // Nada se envió: si quedó abandonada, se retoma
          if (actual.abandonada) return tomar();
          if (actual.hash !== hash)
            throw new ConflictoConDatos(OTROS_DATOS, {});
          throw enCurso();
        }

        const comprobante = await this.repository.findComprobante(
          actual.clave_acceso,
          tx,
        );
        if (comprobante && REUTILIZABLES.includes(comprobante.estado!)) {
          reserva.anterior = {
            hash: actual.hash,
            claveAcceso: actual.clave_acceso,
          };
          return tomar();
        }
        if (actual.hash !== hash) throw new ConflictoConDatos(OTROS_DATOS, {});
        if (!comprobante) throw enCurso(actual.clave_acceso);
        return { comprobante };
      });

      if (!resultado) continue;
      if ('comprobante' in resultado) {
        return { duplicado: await this.duplicado(resultado.comprobante) };
      }
      return resultado;
    }
  }

  /** Justo antes de contactar al SRI. Lanza si otra emisión ganó la reserva. */
  async marcarEnvio(
    reserva: ReservaReferencia,
    claveAcceso: string,
  ): Promise<void> {
    if (await this.repository.marcarEnvio(reserva, claveAcceso)) return;
    throw enCurso((await this.repository.findById(reserva.id))?.clave_acceso);
  }

  /** Solo tiene efecto si no se llegó a enviar. Nunca lanza. */
  async liberar(reserva: ReservaReferencia): Promise<void> {
    try {
      await this.repository.liberar(reserva);
    } catch (error) {
      // Queda como abandonada y se podrá retomar en unos minutos
      this.logger.error(
        `No se pudo liberar la referencia ${reserva.id}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Antes de ejecutar un trabajo de la cola: si un intento anterior ya envió,
   * devuelve su comprobante o lanza, pero no permite emitir otra vez.
   */
  async yaEnviado(
    reserva: ReservaReferencia,
  ): Promise<EmisionDuplicada | null> {
    const actual = await this.repository.findById(reserva.id);
    if (
      !actual?.clave_acceso ||
      actual.clave_acceso === reserva.anterior?.claveAcceso
    ) {
      return null;
    }
    const comprobante = await this.repository.findComprobante(
      actual.clave_acceso,
    );
    if (actual.hash !== reserva.hash || !comprobante) {
      throw enCurso(actual.clave_acceso);
    }
    return this.duplicado(comprobante);
  }

  /**
   * Antes de reenviar un comprobante. Si su referencia ya pasó a otra emisión,
   * reenviarlo daría dos comprobantes; si no, la retiene dejándolo PENDIENTE
   * hasta conocer la respuesta.
   */
  async reclamarReenvio(comprobante: ComprobantesSelect): Promise<void> {
    const referencia = comprobante.id_referencia_externa!;
    const clave: ClaveReferencia = {
      emisor_id: comprobante.emisor_id,
      ambiente: comprobante.ambiente,
      tipo_comprobante: comprobante.tipo_comprobante,
      referencia,
    };
    await this.repository.transaction(async (tx) => {
      await this.repository.insertar(
        { ...clave, hash: '', clave_acceso: comprobante.clave_acceso },
        tx,
      );
      const actual = await this.repository.bloquear(clave, tx);
      if (actual?.clave_acceso !== comprobante.clave_acceso) {
        throw new BadRequestException(
          'La referencia externa de este comprobante ya se usó en otra emisión; no se puede reenviar',
        );
      }
      const vigente = await this.repository.findComprobante(
        comprobante.clave_acceso!,
        tx,
      );
      if (
        ['DEVUELTA', 'NO AUTORIZADO', 'RECHAZADO'].includes(vigente!.estado!)
      ) {
        await this.repository.marcarPendiente(comprobante.id, tx);
      }
    });
  }

  private async duplicado(
    comprobante: ComprobantesSelect,
  ): Promise<EmisionDuplicada> {
    const autorizado = comprobante.estado === 'AUTORIZADO';
    const ruta = autorizado
      ? await this.sriRepository.findXmlAutorizado(comprobante.id)
      : null;
    return {
      success: autorizado,
      claveAcceso: comprobante.clave_acceso!,
      estado: comprobante.estado!,
      ...(autorizado && {
        fechaAutorizacion: comprobante.fecha_autorizacion?.toISOString(),
        numeroAutorizacion: comprobante.numero_autorizacion ?? undefined,
      }),
      xmlAutorizado: (ruta && this.xmlStorage.readXml(ruta)) || undefined,
      duplicado: true,
    };
  }
}
