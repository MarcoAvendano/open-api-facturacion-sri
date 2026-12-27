import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { extractRucFromClaveAcceso } from './utils/clave-acceso.utils';
import {
  calcularDiasHabilesEcuador,
  siguienteDiaHabil,
} from './utils/feriados.utils';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  SriSoapClient,
  FacturaService,
  NotaCreditoService,
  NotaDebitoService,
  RetencionService,
  GuiaRemisionService,
  XmlBuilderService,
} from './services';
import { VinculoCatalogoService } from '../vinculos/vinculo-catalogo.service';
import type { ContextoEmision } from './interfaces/contexto-emision';
import {
  ReferenciaExternaService,
  type EmisionDuplicada,
  type PedidoEmision,
} from './referencias/referencia-externa.service';
import { AnulacionesRepository } from './anulaciones.repository';
import { avisarResultadoSri } from './utils/eventos-comprobante';
import {
  SriRepositoryService,
  type ComprobanteCambios,
} from './services/sri-repository.service';
import type { OrmTx } from '../../database/database.service';
import { XmlStorageService } from './services/xml-storage.service';
import {
  CreateFacturaDto,
  FacturaResponseDto,
  SincronizarComprobanteResponseDto,
  CreateNotaCreditoDto,
  NotaCreditoResponseDto,
  CreateNotaDebitoDto,
  NotaDebitoResponseDto,
  CreateRetencionDto,
  RetencionResponseDto,
  CreateGuiaRemisionDto,
  GuiaRemisionResponseDto,
  EmisionEncoladaResponseDto,
} from './dto';
import type {
  SriAutorizacion,
  SriAutorizacionResponse,
  SriMensaje,
} from './interfaces';
import {
  Ambiente,
  TipoComprobante,
  TIPO_COMPROBANTE_DESCRIPCIONES,
} from './constants';

const formatearMensajes = (mensajes: SriMensaje[]): string[] =>
  mensajes.map(
    (m) =>
      `[${m.tipo}] ${m.identificador}: ${m.mensaje}${m.informacionAdicional ? ` - ${m.informacionAdicional}` : ''}`,
  );

@Injectable()
export class SriService {
  private readonly logger = new Logger(SriService.name);

  constructor(
    private readonly sriSoapClient: SriSoapClient,
    private readonly repository: SriRepositoryService,
    private readonly xmlStorage: XmlStorageService,
    private readonly facturaService: FacturaService,
    private readonly notaCreditoService: NotaCreditoService,
    private readonly notaDebitoService: NotaDebitoService,
    private readonly retencionService: RetencionService,
    private readonly guiaRemisionService: GuiaRemisionService,
    private readonly eventEmitter: EventEmitter2,
    private readonly configService: ConfigService,
    private readonly xmlBuilder: XmlBuilderService,
    private readonly anulaciones: AnulacionesRepository,
    @InjectQueue('sri-emision') private readonly emisionQueue: Queue,
    private readonly vinculos: VinculoCatalogoService,
    private readonly referencias: ReferenciaExternaService,
  ) {}

  /**
   * Con `referenciaExterna`, la reserva antes de emitir o encolar, y la libera
   * si algo falla sin haber llegado a enviar.
   */
  private async conReferencia<T>(
    tipo: TipoComprobante,
    dto: PedidoEmision,
    contexto: ContextoEmision | undefined,
    emitir: (contexto?: ContextoEmision) => Promise<T>,
  ): Promise<T | EmisionDuplicada> {
    if (!dto.referenciaExterna) return emitir(contexto);
    const { reserva, duplicado } = await this.referencias.reservar(
      tipo,
      dto,
      this.configService.get<string>('SRI_EMISION_ASYNC') === 'true',
      contexto?.emisorCompletado,
    );
    if (duplicado) return duplicado;
    if (!reserva) return emitir(contexto);
    try {
      return await emitir({ ...contexto, reserva });
    } catch (error) {
      await this.referencias.liberar(reserva);
      throw error;
    }
  }

  // ==========================================
  // FACTURA — Delegado a FacturaService
  // ==========================================

  /**
   * Emisión de facturas.
   *
   * Desde el 01/01/2026, la transmisión en tiempo real es obligatoria
   * (Resoluciones NAC-DGERCGC25-00000014 y NAC-DGERCGC25-00000017).
   * Por defecto, SRI_EMISION_ASYNC es 'false' para cumplir con emisión
   * síncrona (transmisión inmediata).
   *
   * El modo encolado (SRI_EMISION_ASYNC='true') se mantiene como
   * contingencia para cuando el SRI está caído. En ese caso, los
   * comprobantes se encolan y se procesan automáticamente cuando
   * el SRI vuelve a estar disponible.
   */

  async emitirFactura(
    dto: CreateFacturaDto,
    contexto?: ContextoEmision,
  ): Promise<EmisionEncoladaResponseDto | FacturaResponseDto> {
    return this.conReferencia(
      TipoComprobante.FACTURA,
      dto,
      contexto,
      async (contexto) => {
        const isAsync =
          this.configService.get<string>('SRI_EMISION_ASYNC') === 'true';
        if (!isAsync) {
          return contexto
            ? this.facturaService.emitirFactura(dto, contexto)
            : this.facturaService.emitirFactura(dto);
        }
        const job = await this.emisionQueue.add('emision', {
          tipo: 'FACTURA',
          dto,
          ...(contexto && { contexto }),
        });
        this.logger.log(`Factura encolada con Job ID: ${job.id}`);
        return {
          mensaje: 'Factura encolada para emisión asíncrona',
          jobId: job.id!,
          estado: 'EN_COLA',
        };
      },
    );
  }

  async generarXmlPreview(dto: CreateFacturaDto): Promise<string> {
    return this.facturaService.generarXmlPreview(dto);
  }

  async generarFacturaFirmadaDebug(dto: CreateFacturaDto): Promise<{
    claveAcceso: string;
    xmlSinFirma: string;
    xmlFirmado: string;
  }> {
    return this.facturaService.generarFacturaFirmadaDebug(dto);
  }

  // ==========================================
  // NOTA DE CRÉDITO — Delegado a NotaCreditoService
  // ==========================================

  async emitirNotaCredito(
    dto: CreateNotaCreditoDto,
    contexto?: ContextoEmision,
  ): Promise<EmisionEncoladaResponseDto | NotaCreditoResponseDto> {
    return this.conReferencia(
      TipoComprobante.NOTA_CREDITO,
      dto,
      contexto,
      async (contexto) => {
        const isAsync =
          this.configService.get<string>('SRI_EMISION_ASYNC') === 'true';
        if (!isAsync) {
          return contexto
            ? this.notaCreditoService.emitirNotaCredito(dto, contexto)
            : this.notaCreditoService.emitirNotaCredito(dto);
        }
        const job = await this.emisionQueue.add('emision', {
          tipo: 'NOTA_CREDITO',
          dto,
          ...(contexto && { contexto }),
        });
        this.logger.log(`Nota de crédito encolada con Job ID: ${job.id}`);
        return {
          mensaje: 'Nota de crédito encolada para emisión asíncrona',
          jobId: job.id!,
          estado: 'EN_COLA',
        };
      },
    );
  }

  // ==========================================
  // NOTA DE DÉBITO — Delegado a NotaDebitoService
  // ==========================================

  async emitirNotaDebito(
    dto: CreateNotaDebitoDto,
    contexto?: ContextoEmision,
  ): Promise<EmisionEncoladaResponseDto | NotaDebitoResponseDto> {
    return this.conReferencia(
      TipoComprobante.NOTA_DEBITO,
      dto,
      contexto,
      async (contexto) => {
        const isAsync =
          this.configService.get<string>('SRI_EMISION_ASYNC') === 'true';
        if (!isAsync) {
          return contexto
            ? this.notaDebitoService.emitirNotaDebito(dto, contexto)
            : this.notaDebitoService.emitirNotaDebito(dto);
        }
        const job = await this.emisionQueue.add('emision', {
          tipo: 'NOTA_DEBITO',
          dto,
          ...(contexto && { contexto }),
        });
        this.logger.log(`Nota de débito encolada con Job ID: ${job.id}`);
        return {
          mensaje: 'Nota de débito encolada para emisión asíncrona',
          jobId: job.id!,
          estado: 'EN_COLA',
        };
      },
    );
  }

  // ==========================================
  // RETENCIÓN — Delegado a RetencionService
  // ==========================================

  async emitirRetencion(
    dto: CreateRetencionDto,
    contexto?: ContextoEmision,
  ): Promise<EmisionEncoladaResponseDto | RetencionResponseDto> {
    return this.conReferencia(
      TipoComprobante.COMPROBANTE_RETENCION,
      dto,
      contexto,
      async (contexto) => {
        const isAsync =
          this.configService.get<string>('SRI_EMISION_ASYNC') === 'true';
        if (!isAsync) {
          return contexto
            ? this.retencionService.emitirRetencion(dto, contexto)
            : this.retencionService.emitirRetencion(dto);
        }
        const job = await this.emisionQueue.add('emision', {
          tipo: 'RETENCION',
          dto,
          ...(contexto && { contexto }),
        });
        this.logger.log(`Retención encolada con Job ID: ${job.id}`);
        return {
          mensaje: 'Retención encolada para emisión asíncrona',
          jobId: job.id!,
          estado: 'EN_COLA',
        };
      },
    );
  }

  // ==========================================
  // GUÍA DE REMISIÓN — Delegado a GuiaRemisionService
  // ==========================================

  async emitirGuiaRemision(
    dto: CreateGuiaRemisionDto,
    contexto?: ContextoEmision,
  ): Promise<EmisionEncoladaResponseDto | GuiaRemisionResponseDto> {
    return this.conReferencia(
      TipoComprobante.GUIA_REMISION,
      dto,
      contexto,
      async (contexto) => {
        const isAsync =
          this.configService.get<string>('SRI_EMISION_ASYNC') === 'true';
        if (!isAsync) {
          return contexto
            ? this.guiaRemisionService.emitirGuiaRemision(dto, contexto)
            : this.guiaRemisionService.emitirGuiaRemision(dto);
        }
        const job = await this.emisionQueue.add('emision', {
          tipo: 'GUIA_REMISION',
          dto,
          ...(contexto && { contexto }),
        });
        this.logger.log(`Guía de remisión encolada con Job ID: ${job.id}`);
        return {
          mensaje: 'Guía de remisión encolada para emisión asíncrona',
          jobId: job.id!,
          estado: 'EN_COLA',
        };
      },
    );
  }

  // ==========================================
  // AUTORIZACIÓN Y VALIDACIÓN
  // ==========================================

  /**
   * Consulta el estado de autorización de un comprobante en el SRI
   */
  async consultarAutorizacion(
    claveAcceso: string,
  ): Promise<FacturaResponseDto> {
    const response = await this.sriSoapClient.autorizarComprobante(claveAcceso);

    if (response.autorizaciones && response.autorizaciones.autorizacion) {
      const auth = Array.isArray(response.autorizaciones.autorizacion)
        ? response.autorizaciones.autorizacion[0]
        : response.autorizaciones.autorizacion;

      return {
        success: auth.estado === 'AUTORIZADO',
        claveAcceso,
        estado: auth.estado,
        fechaAutorizacion: auth.fechaAutorizacion,
        numeroAutorizacion: auth.numeroAutorizacion,
        xmlAutorizado: auth.comprobante,
        mensajes: auth.mensajes?.mensaje
          ? Array.isArray(auth.mensajes.mensaje)
            ? auth.mensajes.mensaje
            : [auth.mensajes.mensaje]
          : [],
      };
    }

    return {
      success: false,
      claveAcceso,
      estado: 'NO ENCONTRADO',
      mensajes: [
        {
          identificador: '404',
          mensaje: 'No se encontró el comprobante',
          tipo: 'ADVERTENCIA',
        },
      ],
    };
  }

  /**
   * Valida la estructura de un XML firmado
   */
  async validarXml(
    xmlFirmado: string,
  ): Promise<{ valido: boolean; errores: string[] }> {
    const errores: string[] = [];

    if (!xmlFirmado || typeof xmlFirmado !== 'string') {
      return {
        valido: false,
        errores: [
          'El XML proporcionado está vacío o no es una cadena de texto válida.',
        ],
      };
    }

    // 1. Verificar que es XML parseable usando xmlBuilder
    try {
      await this.xmlBuilder.parseXml(xmlFirmado);
    } catch (e) {
      errores.push(`XML malformado: ${(e as Error).message}`);
      return { valido: false, errores };
    }

    // 2. Verificar tipo de comprobante
    const tiposValidos = [
      '<factura',
      '<notaCredito',
      '<notaDebito',
      '<comprobanteRetencion',
      '<guiaRemision',
    ];
    if (!tiposValidos.some((t) => xmlFirmado.includes(t))) {
      errores.push('El XML no contiene un tipo de comprobante válido');
    }

    // 3. Verificar firma digital
    if (!xmlFirmado.includes('<ds:Signature')) {
      errores.push('El XML no contiene firma digital XAdES-BES');
    }

    // 4. Verificar clave de acceso de 49 dígitos
    if (!xmlFirmado.match(/<claveAcceso>(\d{49})<\/claveAcceso>/)) {
      errores.push('No se encontró una clave de acceso válida de 49 dígitos');
    }

    return {
      valido: errores.length === 0,
      errores,
    };
  }

  // ==========================================
  // CONSULTA DE COMPROBANTES
  // ==========================================

  /**
   * Lista comprobantes con filtros y paginación
   */
  async listarComprobantes(filters: {
    rucEmisor?: string;
    emisorIds?: string[];
    identificacionComprador?: string;
    tipoComprobante?: string;
    estado?: string;
    estados?: string[];
    fechaDesde?: string;
    fechaHasta?: string;
    establecimiento?: string;
    puntoEmision?: string;
    page?: number;
    limit?: number;
    offset?: number;
    cursor?: string;
    ambiente?: Ambiente;
  }): Promise<{
    data: any[];
    meta: { total?: number; page: number; limit: number; totalPages?: number };
    nextCursor?: string | null;
    hasMore?: boolean;
  }> {
    const page = filters.page || 1;
    const limit = filters.limit || 20;
    const offset = filters.offset;

    const result = await this.repository.findComprobantes({
      ...filters,
      page: offset !== undefined ? Math.floor(offset / limit) + 1 : page,
      limit,
    });

    const hasMore = result.data.length > limit;
    const rows = hasMore ? result.data.slice(0, limit) : result.data;

    const data = rows.map((c) => ({
      id: c.id,
      emisorId: c.emisor_id,
      claveAcceso: c.clave_acceso,
      tipoComprobante: c.tipo_comprobante,
      tipoComprobanteDescripcion:
        TIPO_COMPROBANTE_DESCRIPCIONES[c.tipo_comprobante] ||
        c.tipo_comprobante,
      ambiente: c.ambiente,
      fechaEmision: c.fecha_emision,
      establecimiento: c.establecimiento,
      puntoEmision: c.punto_emision,
      secuencial: c.secuencial,
      rucEmisor: c.ruc_emisor,
      razonSocialEmisor: c.razon_social_emisor,
      identificacionComprador: c.identificacion_comprador,
      razonSocialComprador: c.razon_social_comprador,
      referenciaExterna: c.referencia_externa,
      subtotal: parseFloat(c.subtotal ?? '') || 0,
      totalImpuestos: parseFloat(c.total_impuestos) || 0,
      total: parseFloat(c.total ?? '') || 0,
      estado: c.estado,
      fechaAutorizacion: c.fecha_autorizacion,
      numAutorizacion: c.num_autorizacion,
      createdAt: c.created_at,
      updatedAt: c.updated_at,
    }));

    let nextCursor: string | null = null;
    if (hasMore && rows.length > 0) {
      const lastItem = rows[rows.length - 1];
      nextCursor = Buffer.from(
        JSON.stringify({ createdAt: lastItem.created_at, id: lastItem.id }),
      ).toString('base64');
    }

    const meta: {
      total?: number;
      page: number;
      limit: number;
      totalPages?: number;
    } = {
      page,
      limit,
    };

    if (!filters.cursor) {
      meta.total = result.total;
      meta.totalPages = Math.ceil(result.total / limit);
    }

    return {
      data,
      meta,
      nextCursor,
      hasMore,
    };
  }

  /**
   * Obtiene un comprobante por clave de acceso con sus detalles
   */

  async obtenerComprobante(claveAcceso: string) {
    const comprobante =
      await this.repository.findComprobanteConDetalles(claveAcceso);
    if (!comprobante) {
      return null;
    }

    const detalles = await this.repository.findDetallesByComprobanteId(
      comprobante.id,
    );
    const infoAdicional =
      await this.repository.findInfoAdicionalByComprobanteId(comprobante.id);

    return {
      id: comprobante.id,
      claveAcceso: comprobante.clave_acceso,
      tipoComprobante: comprobante.tipo_comprobante,
      tipoComprobanteDescripcion:
        TIPO_COMPROBANTE_DESCRIPCIONES[comprobante.tipo_comprobante] ||
        comprobante.tipo_comprobante,
      ambiente: comprobante.ambiente,
      fechaEmision: comprobante.fecha_emision,
      establecimiento: comprobante.establecimiento,
      puntoEmision: comprobante.punto_emision,
      secuencial: comprobante.secuencial,
      rucEmisor: comprobante.ruc_emisor,
      razonSocialEmisor: comprobante.razon_social_emisor,
      identificacionComprador: comprobante.identificacion_comprador,
      razonSocialComprador: comprobante.razon_social_comprador,
      referenciaExterna: comprobante.id_referencia_externa,
      subtotal: parseFloat(comprobante.subtotal ?? '') || 0,
      totalImpuestos: parseFloat(comprobante.total_impuestos) || 0,
      total: parseFloat(comprobante.total ?? '') || 0,
      estado: comprobante.estado,
      fechaAutorizacion: comprobante.fecha_autorizacion,
      numAutorizacion: comprobante.num_autorizacion,
      createdAt: comprobante.created_at,
      updatedAt: comprobante.updated_at,
      detalles: detalles.map((d) => ({
        id: d.id,
        codigoPrincipal: d.codigo_principal,
        descripcion: d.descripcion,
        cantidad: parseFloat(d.cantidad) || 0,
        precioUnitario: parseFloat(d.precio_unitario) || 0,
        descuento: parseFloat(d.descuento ?? '') || 0,
        subtotal: parseFloat(d.subtotal ?? '') || 0,
      })),
      infoAdicional,
      xmlDisponible: comprobante.xml_disponible,
    };
  }

  /**
   * Obtiene el XML autorizado de un comprobante
   */
  async obtenerXmlAutorizado(claveAcceso: string): Promise<string | null> {
    const comprobante =
      await this.repository.findComprobanteByClaveAcceso(claveAcceso);
    if (!comprobante || !comprobante.id) {
      return null;
    }
    const xmlPath = await this.repository.findXmlAutorizado(comprobante.id);
    if (!xmlPath) {
      return null;
    }
    // Read XML content from file
    return this.xmlStorage.readXml(xmlPath);
  }

  /**
   * Anula un comprobante que NO ha sido autorizado por el SRI
   * Solo permite anular comprobantes con estado diferente a AUTORIZADO
   *
   * Validaciones:
   * - #3: Bloquear anulación de facturas a consumidor final (identificación 9999999999999)
   * - #4: Validar plazo de anulación en línea (hasta día 7 del mes siguiente a la emisión)
   */
  async anularComprobante(
    claveAcceso: string,
  ): Promise<{ message: string; claveAcceso: string; estadoAnterior: string }> {
    // El bloqueo pone en fila esta anulación con las solicitudes simultáneas
    const comprobante = await this.repository.executeInTransaction(
      async (tx) => {
        const comprobante = await this.repository.lockComprobanteByClaveAcceso(
          claveAcceso,
          tx,
        );

        if (!comprobante) {
          throw new BadRequestException(
            `Comprobante ${claveAcceso} no encontrado`,
          );
        }

        const estadoActual = comprobante.estado as string;

        // No permitir anular comprobantes autorizados
        if (estadoActual === 'AUTORIZADO') {
          throw new BadRequestException(
            'No se puede anular un comprobante que ya fue AUTORIZADO por el SRI. ' +
              'Para anular comprobantes autorizados, debe emitir una Nota de Crédito.',
          );
        }

        // No permitir anular si ya está anulado
        if (estadoActual === 'ANULADO') {
          throw new BadRequestException('El comprobante ya está ANULADO');
        }

        await this.validarSinSolicitudPendiente(claveAcceso, tx);

        // #3: Bloquear anulación de facturas a consumidor final
        if (
          comprobante.tipo_comprobante === '01' &&
          comprobante.receptor_identificacion === '9999999999999'
        ) {
          throw new BadRequestException(
            'No se puede anular una factura emitida a Consumidor Final (identificación 9999999999999). ' +
              'Las facturas a consumidor final no son anulables en línea.',
          );
        }

        // #4: Validar plazo de anulación en línea (hasta día 7 del mes siguiente a la emisión)
        // Excepción: retenciones ISD no tienen plazo de anulación (Art. 26 Reglamento ISD)
        const esRetencionISD =
          comprobante.tipo_comprobante === '07' &&
          (await this.esComprobanteRetencionISD(comprobante.id, tx));

        if (!esRetencionISD) {
          const fechaEmision = new Date(comprobante.fecha_emision);
          const ahora = new Date();
          const dia7MesSiguiente = new Date(
            fechaEmision.getFullYear(),
            fechaEmision.getMonth() + 1,
            7,
            23,
            59,
            59,
            999,
          );

          // NAC-DGERCGC25-00000017: si el día 7 cae en fin de semana o feriado,
          // el plazo se extiende al siguiente día hábil
          const plazoFinal = siguienteDiaHabil(dia7MesSiguiente);

          if (ahora > plazoFinal) {
            throw new BadRequestException(
              `El plazo para anular en línea ha expirado. Solo se puede anular hasta el día 7 del mes siguiente a la emisión ` +
                `(límite: ${plazoFinal.toLocaleDateString('es-EC')}). ` +
                `Fecha de emisión del comprobante: ${fechaEmision.toLocaleDateString('es-EC')}.`,
            );
          }
        }

        // Actualizar estado a ANULADO
        await this.repository.updateComprobante(
          comprobante.id,
          { estado: 'ANULADO', estado_sri: 'ANULADO' },
          tx,
        );
        return comprobante;
      },
    );
    const estadoActual = comprobante.estado as string;

    this.logger.log(
      `Comprobante ${claveAcceso} anulado. Estado anterior: ${estadoActual}`,
    );

    // #6: Emitir evento de anulación para notificación
    this.eventEmitter.emit('comprobante.anulado', {
      claveAcceso,
      tipoComprobante: comprobante.tipo_comprobante,
      estadoAnterior: estadoActual,
    });

    return {
      message: 'Comprobante anulado exitosamente',
      claveAcceso,
      estadoAnterior: estadoActual,
    };
  }

  /**
   * Reintenta enviar un comprobante DEVUELTA al SRI
   * Lee el XML firmado guardado y lo reenvía
   */
  async reintentarComprobante(claveAcceso: string): Promise<{
    claveAcceso: string;
    estado: string;
    fechaAutorizacion?: string;
    mensaje: string;
    errores?: string[];
  }> {
    const comprobante =
      await this.repository.findComprobanteByClaveAcceso(claveAcceso);

    if (!comprobante) {
      throw new BadRequestException(`Comprobante ${claveAcceso} no encontrado`);
    }

    const estadoActual = comprobante.estado as string;

    // Solo permitir reintentar si está DEVUELTA o RECHAZADO
    const estadosReintentables = [
      'DEVUELTA',
      'RECHAZADO',
      'PENDIENTE',
      'EN PROCESO',
    ];
    if (!estadosReintentables.includes(estadoActual)) {
      throw new BadRequestException(
        `No se puede reintentar un comprobante con estado ${estadoActual}. ` +
          `Solo se pueden reintentar comprobantes con estado: ${estadosReintentables.join(', ')}`,
      );
    }

    await this.validarSinSolicitudPendiente(claveAcceso);

    // Obtener path del XML firmado desde la BD
    const xmlRecord = await this.repository.findXmlByComprobanteId(
      comprobante.id,
    );

    if (!xmlRecord?.xml_firmado_path) {
      throw new BadRequestException(
        `No existe registro de XML firmado para el comprobante ${claveAcceso}. ` +
          `El comprobante no puede ser reenviado.`,
      );
    }

    // Normalizar path para cross-platform (Windows/Linux)
    const xmlFirmadoPath = xmlRecord.xml_firmado_path.replace(/\\/g, '/');
    const xmlFirmado = this.xmlStorage.readXml(xmlFirmadoPath);

    if (!xmlFirmado) {
      throw new BadRequestException(
        `No se encontró el archivo XML firmado en: ${xmlFirmadoPath}. ` +
          `El archivo puede haber sido eliminado.`,
      );
    }

    this.logger.log(`Reenviando comprobante ${claveAcceso} al SRI`);

    if (comprobante.id_referencia_externa) {
      await this.referencias.reclamarReenvio(comprobante);
    }

    // Reenviar al SRI
    const resultado = await this.sriSoapClient.enviarYAutorizar(
      xmlFirmado,
      claveAcceso,
    );

    // Actualizar estado del comprobante
    const esAutorizado = resultado.success && resultado.estado === 'AUTORIZADO';
    const { estado: nuevoEstado, cambio } = await this.guardarResultadoSri(
      claveAcceso,
      comprobante.id,
      {
        estado: esAutorizado ? 'AUTORIZADO' : resultado.estado,
        estado_sri: resultado.estado,
        fecha_autorizacion: resultado.fechaAutorizacion,
        numero_autorizacion: resultado.numeroAutorizacion,
      },
    );

    // Si fue autorizado, guardar XML autorizado
    if (esAutorizado && resultado.xmlAutorizado) {
      // Extraer datos para guardar el XML
      const rucEmisor = extractRucFromClaveAcceso(claveAcceso);
      const fecha = new Date(comprobante.fecha_emision);

      const autorizadoPath = this.xmlStorage.saveXml(
        rucEmisor,
        claveAcceso,
        fecha,
        'autorizado',
        resultado.xmlAutorizado,
      );
      await this.repository.saveXml({
        comprobante_id: comprobante.id,
        xml_autorizado_path: autorizadoPath,
      });
    }

    this.logger.log(
      `Comprobante ${claveAcceso} reenviado. Nuevo estado: ${nuevoEstado}`,
    );

    if (cambio) {
      avisarResultadoSri(
        this.eventEmitter,
        {
          emisorId: comprobante.emisor_id,
          claveAcceso,
          tipoComprobante: comprobante.tipo_comprobante,
          secuencial: comprobante.secuencial,
        },
        resultado,
      );
    }

    // Convert mensajes to string array
    const errores = formatearMensajes(resultado.mensajes);

    return {
      claveAcceso,
      estado: nuevoEstado,
      fechaAutorizacion: resultado.fechaAutorizacion,
      mensaje: esAutorizado
        ? 'Comprobante autorizado exitosamente'
        : `Comprobante ${nuevoEstado.toLowerCase()}`,
      errores: errores.length > 0 ? errores : undefined,
    };
  }

  /**
   * Verifica el estado de un comprobante directamente en el SRI
   * NO modifica la BD local, solo consulta
   */
  async verificarEnSri(claveAcceso: string): Promise<{
    claveAcceso: string;
    existeEnSri: boolean;
    estado: string;
    fechaAutorizacion?: string;
    numeroAutorizacion?: string;
    mensajes?: string[];
    estadoLocal?: string;
    sincronizado: boolean;
  }> {
    if (claveAcceso.length !== 49) {
      throw new BadRequestException('La clave de acceso debe tener 49 dígitos');
    }

    // 1. Consultar estado en nuestra BD
    const comprobanteLocal =
      await this.repository.findComprobanteByClaveAcceso(claveAcceso);
    const estadoLocal = comprobanteLocal?.estado;

    // 2. Consultar directamente al SRI
    this.logger.log(`Consultando estado en SRI para: ${claveAcceso}`);
    const respuestaSri =
      await this.sriSoapClient.autorizarComprobante(claveAcceso);

    // 3. Analizar respuesta del SRI
    let existeEnSri = false;
    let estadoSri = 'NO EXISTE';
    let fechaAutorizacion: string | undefined;
    let numeroAutorizacion: string | undefined;
    let mensajes: string[] = [];

    if (
      respuestaSri.autorizaciones &&
      respuestaSri.autorizaciones.autorizacion
    ) {
      existeEnSri = true;
      const auth = Array.isArray(respuestaSri.autorizaciones.autorizacion)
        ? respuestaSri.autorizaciones.autorizacion[0]
        : respuestaSri.autorizaciones.autorizacion;

      estadoSri = auth.estado || 'DESCONOCIDO';
      fechaAutorizacion = auth.fechaAutorizacion;
      numeroAutorizacion = auth.numeroAutorizacion;

      // Extraer mensajes si los hay
      if (auth.mensajes?.mensaje) {
        const msgs = Array.isArray(auth.mensajes.mensaje)
          ? auth.mensajes.mensaje
          : [auth.mensajes.mensaje];
        mensajes = msgs.map(
          (m: any) =>
            `[${m.tipo || 'INFO'}] ${m.identificador || ''}: ${m.mensaje || ''}`,
        );
      }
    }

    // 4. Determinar si está sincronizado
    const sincronizado =
      estadoLocal === estadoSri ||
      (estadoLocal === 'AUTORIZADO' && estadoSri === 'AUTORIZADO');

    this.logger.log(
      `Estado SRI: ${estadoSri}, Estado Local: ${estadoLocal || 'No existe'}, Sincronizado: ${sincronizado}`,
    );

    return {
      claveAcceso,
      existeEnSri,
      estado: estadoSri,
      fechaAutorizacion,
      numeroAutorizacion,
      mensajes: mensajes.length > 0 ? mensajes : undefined,
      estadoLocal: estadoLocal || undefined,
      sincronizado,
    };
  }

  /**
   * Guarda lo que respondió el SRI a una consulta de autorización y avisa.
   * Sin `auth` el SRI no tiene el comprobante y no se cambia nada.
   */
  private async aplicarAutorizacion(
    comp: {
      id: string;
      claveAcceso: string;
      emisorId: string;
      tipoComprobante: string;
      secuencial: string;
      fechaEmision: string | Date;
      /** Si es el que responde el SRI, un rechazo no se guarda ni se avisa otra vez. */
      estadoActual?: string;
    },
    respuesta: SriAutorizacionResponse,
  ): Promise<{ auth?: SriAutorizacion; actualizado: boolean }> {
    const autorizacion = respuesta.autorizaciones?.autorizacion;
    const auth = Array.isArray(autorizacion) ? autorizacion[0] : autorizacion;
    if (!auth) return { actualizado: false };

    const estado = auth.estado as string;
    const corto = comp.claveAcceso.slice(-8);

    if (estado === 'AUTORIZADO') {
      const { cambio } = await this.guardarResultadoSri(
        comp.claveAcceso,
        comp.id,
        {
          estado: 'AUTORIZADO',
          estado_sri: 'AUTORIZADO',
          fecha_autorizacion: auth.fechaAutorizacion,
          numero_autorizacion: auth.numeroAutorizacion,
        },
      );

      if (auth.comprobante) {
        const autorizadoPath = this.xmlStorage.saveXml(
          extractRucFromClaveAcceso(comp.claveAcceso),
          comp.claveAcceso,
          new Date(comp.fechaEmision),
          'autorizado',
          auth.comprobante,
        );
        await this.repository.saveXml({
          comprobante_id: comp.id,
          xml_autorizado_path: autorizadoPath,
        });
      }

      this.logger.log(`...${corto}: Actualizado a AUTORIZADO desde SRI`);
      // Otra consulta simultánea pudo guardarlo y avisar antes
      if (cambio) {
        this.eventEmitter.emit('comprobante.autorizado', {
          emisorId: comp.emisorId,
          claveAcceso: comp.claveAcceso,
          tipoComprobante: comp.tipoComprobante,
          secuencial: comp.secuencial,
          fechaAutorizacion: auth.fechaAutorizacion,
          numeroAutorizacion: auth.numeroAutorizacion,
        });
      }
      return { auth, actualizado: true };
    }

    if (
      estado === comp.estadoActual ||
      !['RECHAZADO', 'DEVUELTA', 'NO AUTORIZADO'].includes(estado)
    ) {
      return { auth, actualizado: false };
    }
    const { cambio } = await this.guardarResultadoSri(
      comp.claveAcceso,
      comp.id,
      { estado, estado_sri: estado },
    );
    if (cambio) {
      this.logger.log(`...${corto}: Actualizado a ${estado} desde SRI`);
      this.eventEmitter.emit('comprobante.rechazado', {
        emisorId: comp.emisorId,
        claveAcceso: comp.claveAcceso,
        tipoComprobante: comp.tipoComprobante,
        estado,
        mensajes: auth.mensajes?.mensaje || [],
      });
    }
    return { auth, actualizado: cambio };
  }

  /**
   * Consulta la autorización de un comprobante y guarda el resultado. No
   * reenvía el XML, y un AUTORIZADO se devuelve tal cual.
   */
  async sincronizarComprobante(
    claveAcceso: string,
  ): Promise<SincronizarComprobanteResponseDto> {
    const comprobante =
      await this.repository.findComprobanteByClaveAcceso(claveAcceso);
    if (!comprobante) {
      throw new NotFoundException(`Comprobante ${claveAcceso} no encontrado`);
    }
    const estadoAnterior = comprobante.estado as string;

    let auth: SriAutorizacion | undefined;
    let actual = comprobante;
    const consultar = estadoAnterior !== 'AUTORIZADO';
    if (consultar) {
      ({ auth } = await this.aplicarAutorizacion(
        {
          id: comprobante.id,
          claveAcceso,
          emisorId: comprobante.emisor_id,
          tipoComprobante: comprobante.tipo_comprobante,
          secuencial: comprobante.secuencial,
          fechaEmision: comprobante.fecha_emision,
          estadoActual: estadoAnterior,
        },
        await this.sriSoapClient.autorizarComprobante(claveAcceso),
      ));
      actual =
        (await this.repository.findComprobanteByClaveAcceso(claveAcceso))!;
    }

    const estado = actual.estado as string;
    const actualizado = estado !== estadoAnterior;
    const estadoSri = consultar
      ? auth
        ? auth.estado || 'DESCONOCIDO'
        : 'NO EXISTE'
      : undefined;
    const autorizado = estado === 'AUTORIZADO';
    const mensajes = auth?.mensajes?.mensaje;
    const errores = formatearMensajes(mensajes ? [mensajes].flat() : []);

    let mensaje = `El SRI responde ${estadoSri}; el estado no cambió`;
    if (actualizado) mensaje = `Comprobante actualizado a ${estado}`;
    else if (!consultar) mensaje = 'El comprobante ya está AUTORIZADO';
    else if (!auth) {
      mensaje = 'El SRI no tiene este comprobante; no se cambió nada';
    }

    return {
      claveAcceso,
      estado,
      estadoAnterior,
      ...(estadoSri && { estadoSri }),
      actualizado,
      ...(autorizado && {
        fechaAutorizacion: actual.fecha_autorizacion?.toISOString(),
        numeroAutorizacion: actual.numero_autorizacion ?? undefined,
      }),
      mensaje,
      ...(errores.length > 0 && { errores }),
    };
  }

  /**
   * Sincroniza comprobantes pendientes con el SRI
   * Flujo inteligente:
   * 1. Consulta SRI primero (evita duplicados)
   * 2. Si AUTORIZADO en SRI → actualiza BD local
   * 3. Si NO EXISTE en SRI y reintentar=true → reenvía XML firmado
   */
  async sincronizarConSri(options: {
    estados?: string[];
    reintentar?: boolean;
    limite?: number;
    rucEmisor?: string;
    emisorIds?: string[];
  }): Promise<{
    procesados: number;
    actualizados: number;
    reintentados: number;
    errores: number;
    detalle: Array<{
      claveAcceso: string;
      estadoAnterior: string;
      estadoSri: string;
      accion: string;
    }>;
  }> {
    const estados = options.estados || ['PENDIENTE', 'EN PROCESO', 'DEVUELTA'];
    const reintentar = options.reintentar || false;
    const limiteGlobal = Math.min(
      options.limite || 200,
      this.configService.get<number>('SRI_SYNC_MAX_LIMIT', 500),
    );
    const BATCH_SIZE = 50;

    this.logger.log(
      `Sincronizando comprobantes con estados: ${estados.join(', ')}, reintentar: ${reintentar}, limite: ${limiteGlobal}`,
    );

    const detalle: Array<{
      claveAcceso: string;
      estadoAnterior: string;
      estadoSri: string;
      accion: string;
    }> = [];
    let actualizados = 0;
    let reintentados = 0;
    let errores = 0;
    let totalProcesados = 0;
    let hasMore = true;

    while (hasMore && totalProcesados < limiteGlobal) {
      const batchLimit = Math.min(BATCH_SIZE, limiteGlobal - totalProcesados);

      // Siempre el primer lote: los que cambian de estado salen del filtro, y
      // avanzar de página saltaría pendientes
      const resultado = await this.listarComprobantes({
        estados,
        rucEmisor: options.rucEmisor,
        emisorIds: options.emisorIds,
        limit: batchLimit,
      });

      // El WHERE ya filtra por estados en la query SQL, no necesitamos .filter() redundante
      const comprobantes = resultado.data;

      if (comprobantes.length === 0) {
        hasMore = false;
        break;
      }

      if (comprobantes.length < batchLimit) {
        hasMore = false;
      }

      // Rate limiting configurable para evitar baneos de IP del SRI
      const delayMs = this.configService.get<number>(
        'SRI_REQUEST_DELAY_MS',
        150,
      );
      let syncProcessed = 0;

      for (const comp of comprobantes) {
        try {
          const estadoAnterior = comp.estado;

          this.logger.log(
            `Consultando SRI para: ...${comp.claveAcceso.slice(-8)}`,
          );
          const respuestaSri = await this.sriSoapClient.autorizarComprobante(
            comp.claveAcceso,
          );

          const { auth, actualizado } = await this.aplicarAutorizacion(
            {
              id: comp.id as string,
              claveAcceso: comp.claveAcceso,
              emisorId: comp.emisorId,
              tipoComprobante: comp.tipoComprobante,
              secuencial: comp.secuencial,
              fechaEmision: comp.fechaEmision,
            },
            respuestaSri,
          );

          const estadoSri = auth ? auth.estado || 'DESCONOCIDO' : 'NO EXISTE';
          let accion = 'SIN_CAMBIOS';

          if (auth) {
            if (actualizado) {
              accion = 'ACTUALIZADO';
              actualizados++;
            }
          } else {
            if (reintentar) {
              try {
                await this.reintentarComprobante(comp.claveAcceso);
                accion = 'REINTENTADO';
                reintentados++;
                this.logger.log(
                  `...${comp.claveAcceso.slice(-8)}: Reenviado al SRI`,
                );
              } catch (retryError) {
                accion = 'ERROR_REINTENTO';
                errores++;
                this.logger.error(
                  `...${comp.claveAcceso.slice(-8)}: Error al reintentar - ${(retryError as Error).message}`,
                );
              }
            } else {
              accion = 'PENDIENTE_REINTENTO';
            }
          }

          detalle.push({
            claveAcceso: comp.claveAcceso,
            estadoAnterior,
            estadoSri,
            accion,
          });
        } catch (error) {
          errores++;
          detalle.push({
            claveAcceso: comp.claveAcceso,
            estadoAnterior: comp.estado,
            estadoSri: 'ERROR',
            accion: `ERROR: ${(error as Error).message}`,
          });
          this.logger.error(
            `Error procesando ...${comp.claveAcceso.slice(-8)}: ${(error as Error).message}`,
          );
        } finally {
          // Delay entre llamadas para no saturar el SRI
          syncProcessed++;
          if (syncProcessed % 50 === 0) {
            this.logger.log(
              `Sincronización progreso: ${totalProcesados + syncProcessed}/${limiteGlobal}`,
            );
          }
          if (syncProcessed < comprobantes.length) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
        }
      }

      totalProcesados += comprobantes.length;
    }

    this.logger.log(
      `Sincronización completada: ${totalProcesados} procesados, ${actualizados} actualizados, ${reintentados} reintentados, ${errores} errores`,
    );

    return {
      procesados: totalProcesados,
      actualizados,
      reintentados,
      errores,
      detalle,
    };
  }

  // ==========================================
  // ANULACIÓN CON ACEPTACIÓN DEL RECEPTOR (#5)
  // ==========================================

  /**
   * Crea una solicitud de anulación que requiere aceptación del receptor.
   * Aplica para retenciones (07), notas de crédito (04) y notas de débito (05).
   * El receptor tiene 5 días hábiles para responder.
   */
  async crearSolicitudAnulacion(
    claveAcceso: string,
    motivo?: string,
  ): Promise<{
    id: string;
    claveAcceso: string;
    estado: string;
    mensaje: string;
  }> {
    // El bloqueo del comprobante pone en fila las solicitudes simultáneas: la
    // segunda ve lo que confirmó la primera
    const { comprobante, solicitud, automatica } =
      await this.repository.executeInTransaction(async (tx) => {
        const comprobante = await this.repository.lockComprobanteByClaveAcceso(
          claveAcceso,
          tx,
        );

        if (!comprobante) {
          throw new BadRequestException(
            `Comprobante ${claveAcceso} no encontrado`,
          );
        }

        const tiposRequierenAceptacion = ['04', '05', '07'];
        if (!tiposRequierenAceptacion.includes(comprobante.tipo_comprobante)) {
          throw new BadRequestException(
            'Solo las retenciones, notas de crédito y notas de débito requieren aceptación del receptor para anulación.',
          );
        }

        if (comprobante.estado === 'AUTORIZADO') {
          throw new BadRequestException(
            'No se puede anular un comprobante AUTORIZADO. Emita una nota de crédito.',
          );
        }

        if (comprobante.estado === 'ANULADO') {
          throw new BadRequestException('El comprobante ya está ANULADO');
        }

        // Verificar si ya existe una solicitud pendiente
        const [existing] = await this.anulaciones.findPendientes(
          claveAcceso,
          tx,
        );
        if (existing) {
          throw new BadRequestException(
            `Ya existe una solicitud de anulación pendiente (ID: ${existing.id}) para este comprobante.`,
          );
        }

        const data = {
          comprobante_clave_acceso: claveAcceso,
          tipo_comprobante: comprobante.tipo_comprobante,
          emisor_ruc: extractRucFromClaveAcceso(claveAcceso),
          receptor_identificacion: comprobante.receptor_identificacion || '',
          motivo_solicitud: motivo || null,
        };

        // NAC-DGERCGC25-00000017: Auto-anulación sin aceptación del receptor
        // cuando el receptor es del exterior (tipo identificación '08') o
        // fallecido. La anulación procede al ingresar la solicitud.
        const automatica = await this.esAnulacionAutomatica(comprobante);

        if (!automatica) {
          const solicitud = await this.anulaciones.create(data, tx);
          return { comprobante, solicitud, automatica };
        }

        // Anular directamente sin crear solicitud pendiente
        await this.repository.updateComprobante(
          comprobante.id,
          { estado: 'ANULADO', estado_sri: 'ANULADO' },
          tx,
        );

        // Registrar la solicitud como ACEPTADA automáticamente
        const solicitud = await this.anulaciones.createAceptada(
          {
            ...data,
            respuesta_motivo:
              'Anulación automática - receptor exterior/fallecido',
          },
          tx,
        );
        return { comprobante, solicitud, automatica };
      });

    if (automatica) {
      this.logger.log(
        `Auto-anulación procesada para ${claveAcceso}. Receptor exterior/fallecido. ID: ${solicitud.id}`,
      );

      this.eventEmitter.emit('comprobante.anulado', {
        claveAcceso,
        tipoComprobante: comprobante.tipo_comprobante,
        estadoAnterior: comprobante.estado,
      });

      return {
        id: solicitud.id,
        claveAcceso,
        estado: 'ACEPTADA',
        mensaje:
          'Anulación automática procesada. El receptor es del exterior o fallecido, no se requiere aceptación.',
      };
    }

    this.logger.log(
      `Solicitud de anulación creada para ${claveAcceso}. ID: ${solicitud.id}`,
    );

    return {
      id: solicitud.id,
      claveAcceso,
      estado: solicitud.estado,
      mensaje:
        'Solicitud de anulación creada. El receptor tiene 5 días hábiles para responder.',
    };
  }

  /**
   * El receptor responde a una solicitud de anulación (aceptar o rechazar).
   */
  async responderSolicitudAnulacion(
    solicitudId: string,
    respuesta: 'ACEPTADA' | 'RECHAZADA',
    motivoRespuesta?: string,
  ): Promise<{
    solicitudId: string;
    claveAcceso: string;
    estado: string;
    mensaje: string;
  }> {
    // La respuesta se decide con un UPDATE condicionado a que siga pendiente,
    // y el comprobante cambia en la misma transacción
    const solicitud = await this.repository.executeInTransaction(async (tx) => {
      const solicitud = await this.anulaciones.findById(solicitudId, tx);

      if (!solicitud) {
        throw new BadRequestException(
          `Solicitud de anulación ${solicitudId} no encontrada`,
        );
      }

      const yaRespondida = (estado: string) =>
        new BadRequestException(
          `La solicitud ya fue respondida (estado: ${estado})`,
        );
      if (solicitud.estado !== 'PENDIENTE') {
        throw yaRespondida(solicitud.estado);
      }

      // Verificar plazo de 5 días hábiles
      const vencida = this.solicitudVencida(solicitud.creado_at);

      const cambiada = vencida
        ? await this.anulaciones.expirar(solicitudId, tx)
        : await this.anulaciones.responder(
            solicitudId,
            respuesta,
            motivoRespuesta || null,
            tx,
          );
      if (!cambiada) {
        const actual = await this.anulaciones.findById(solicitudId, tx);
        throw yaRespondida(actual!.estado);
      }

      let estadoAnterior: string | null | undefined;
      if (!vencida && respuesta === 'ACEPTADA') {
        // El SRI pudo autorizarlo después de creada la solicitud
        const comprobante = await this.repository.lockComprobanteByClaveAcceso(
          solicitud.comprobante_clave_acceso,
          tx,
        );
        if (comprobante?.estado === 'AUTORIZADO') {
          throw new BadRequestException(
            'No se puede anular un comprobante AUTORIZADO. Emita una nota de crédito.',
          );
        }
        estadoAnterior = comprobante?.estado;

        // Anular el comprobante
        await this.repository.updateComprobanteByClaveAcceso(
          solicitud.comprobante_clave_acceso,
          { estado: 'ANULADO', estado_sri: 'ANULADO' },
          tx,
        );
      }
      return { ...solicitud, vencida, estadoAnterior };
    });

    // Fuera de la transacción: la solicitud debe quedar EXPIRADA
    if (solicitud.vencida) {
      throw new BadRequestException(
        'El plazo de 5 días hábiles para responder ha expirado.',
      );
    }

    if (respuesta === 'ACEPTADA') {
      this.eventEmitter.emit('comprobante.anulado', {
        claveAcceso: solicitud.comprobante_clave_acceso,
        tipoComprobante: solicitud.tipo_comprobante,
        estadoAnterior: solicitud.estadoAnterior,
      });

      this.logger.log(
        `Comprobante ${solicitud.comprobante_clave_acceso} anulado por aceptación del receptor.`,
      );
    } else {
      this.logger.log(
        `Solicitud de anulación ${solicitudId} rechazada por el receptor.`,
      );
    }

    return {
      solicitudId,
      claveAcceso: solicitud.comprobante_clave_acceso,
      estado: respuesta,
      mensaje:
        respuesta === 'ACEPTADA'
          ? 'Anulación aceptada. El comprobante ha sido anulado.'
          : 'Anulación rechazada por el receptor.',
    };
  }

  /**
   * Consulta el estado de una solicitud de anulación.
   */
  async consultarSolicitudAnulacion(solicitudId: string): Promise<{
    id: string;
    comprobanteClaveAcceso: string;
    tipoComprobante: string;
    emisorRuc: string;
    receptorIdentificacion: string;
    estado: string;
    motivoSolicitud: string | null;
    respuestaMotivo: string | null;
    respondidoAt: Date | null;
    creadoAt: Date | null;
  }> {
    const s = await this.anulaciones.findById(solicitudId);

    if (!s) {
      throw new BadRequestException(`Solicitud ${solicitudId} no encontrada`);
    }

    return {
      id: s.id,
      comprobanteClaveAcceso: s.comprobante_clave_acceso,
      tipoComprobante: s.tipo_comprobante,
      emisorRuc: s.emisor_ruc,
      receptorIdentificacion: s.receptor_identificacion,
      estado: s.estado,
      motivoSolicitud: s.motivo_solicitud,
      respuestaMotivo: s.respuesta_motivo,
      respondidoAt: s.respondido_at,
      creadoAt: s.creado_at,
    };
  }

  /**
   * Calcula días hábiles entre dos fechas (excluyendo fines de semana
   * y feriados nacionales del Ecuador).
   */
  private calcularDiasHabiles(inicio: Date, fin: Date): number {
    return calcularDiasHabilesEcuador(inicio, fin);
  }

  /**
   * NAC-DGERCGC25-00000017: Determina si la anulación es automática
   * (sin requerir aceptación del receptor) cuando el receptor:
   * - Es del exterior (tipo identificación '08')
   * - Se encuentra registrado como "fallecido" en el Registro Civil
   *
   * Nota: La verificación de fallecidos requiere integración con Registro Civil.
   * Por ahora se implementa la lógica de exterior. La verificación de fallecidos
   * se puede agregar mediante un servicio externo o consulta a la BD de emisores.
   */
  private async esAnulacionAutomatica(comprobante: any): Promise<boolean> {
    // Receptor del exterior: tipo identificación '08' (IDENTIFICACION_EXTERIOR)
    if (comprobante.receptor_tipo_identificacion === '08') {
      return true;
    }

    // Receptor fallecido: verificar flag en la BD o servicio externo
    // TODO: Integrar con Registro Civil para verificar estado de la persona
    // Por ahora, se puede marcar manualmente via info_adicional o campo en comprobantes
    if (comprobante.receptor_fallecido === true) {
      return true;
    }

    return false;
  }

  /**
   * Verifica si un comprobante de retención contiene retenciones de ISD
   * (Impuesto a la Salida de Divisas), las cuales están exentas del plazo
   * de anulación del día 7 per NAC-DGERCGC25-00000017.
   */
  private async esComprobanteRetencionISD(
    comprobanteId: string,
    tx: OrmTx,
  ): Promise<boolean> {
    return this.repository.existsRetencionIsd(comprobanteId, tx);
  }

  /** El receptor tiene 5 días hábiles para responder. */
  private solicitudVencida(creadoAt: Date | null): boolean {
    return this.calcularDiasHabiles(new Date(creadoAt ?? 0), new Date()) > 5;
  }

  /**
   * Con una anulación por responder, el comprobante no se reenvía ni se anula
   * por otra vía. Una solicitud vencida ya no se puede aceptar: no cuenta.
   */
  private async validarSinSolicitudPendiente(
    claveAcceso: string,
    tx?: OrmTx,
  ): Promise<void> {
    const pendientes = await this.anulaciones.findPendientes(claveAcceso, tx);
    const vigente = pendientes.find((s) => !this.solicitudVencida(s.creado_at));
    if (vigente) {
      throw new BadRequestException(
        `El comprobante tiene una solicitud de anulación pendiente (ID: ${vigente.id}). Respóndala antes de continuar.`,
      );
    }
  }

  /**
   * Guarda lo que respondió el SRI y devuelve el estado que queda. Mientras se
   * esperaba, el comprobante pudo anularse o autorizarse por otra vía: solo una
   * autorización, que es definitiva ante el SRI, reemplaza esos estados.
   * `cambio` es falso si la respuesta no aporta nada nuevo.
   */
  private async guardarResultadoSri(
    claveAcceso: string,
    comprobanteId: string,
    cambios: ComprobanteCambios & { estado: string },
  ): Promise<{ estado: string; cambio: boolean }> {
    const guardado = await this.repository.executeInTransaction(async (tx) => {
      const actual = await this.repository.lockComprobanteByClaveAcceso(
        claveAcceso,
        tx,
      );
      const definitivo =
        actual?.estado === 'ANULADO' || actual?.estado === 'AUTORIZADO';
      if (definitivo && cambios.estado !== 'AUTORIZADO') {
        return { estado: actual.estado as string, cambio: false };
      }
      if (actual?.estado === 'ANULADO') {
        this.logger.warn(
          `...${claveAcceso.slice(-8)}: el SRI autorizó un comprobante anulado localmente; queda AUTORIZADO`,
        );
      }
      await this.repository.updateComprobante(comprobanteId, cambios, tx);
      return {
        estado: cambios.estado,
        cambio: actual?.estado !== 'AUTORIZADO',
      };
    });
    // Sincronización y reintento: una autorización tardía crea en el catálogo
    if (guardado.estado === 'AUTORIZADO') {
      await this.vinculos.vincular(claveAcceso);
    }
    return guardado;
  }

  // ==========================================
  // ANULACIÓN MASIVA (#8)
  // ==========================================

  /**
   * Anula múltiples comprobantes en lote.
   * Aplica las mismas validaciones que anularComprobante individualmente.
   */
  async anularMasivamente(clavesAcceso: string[]): Promise<{
    procesados: number;
    anulados: number;
    errores: number;
    detalle: Array<{ claveAcceso: string; estado: string; error?: string }>;
  }> {
    const BATCH_SIZE = 100;
    let procesados = 0;
    let anulados = 0;
    let errores = 0;
    const detalle: Array<{
      claveAcceso: string;
      estado: string;
      error?: string;
    }> = [];

    for (let i = 0; i < clavesAcceso.length; i += BATCH_SIZE) {
      const batch = clavesAcceso.slice(i, i + BATCH_SIZE);

      for (const claveAcceso of batch) {
        try {
          await this.anularComprobante(claveAcceso);
          detalle.push({ claveAcceso, estado: 'ANULADO' });
          anulados++;
        } catch (error) {
          detalle.push({
            claveAcceso,
            estado: 'ERROR',
            error: (error as Error).message,
          });
          errores++;
        }
        procesados++;
      }

      this.logger.log(
        `Anulación masiva: ${procesados}/${clavesAcceso.length} procesados`,
      );
    }

    this.logger.log(
      `Anulación masiva completada: ${procesados} procesados, ${anulados} anulados, ${errores} errores`,
    );

    return { procesados, anulados, errores, detalle };
  }
}
