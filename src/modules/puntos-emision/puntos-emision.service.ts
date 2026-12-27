import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import type {
  PuntosEmisionUpdate,
  SecuencialesSelect,
} from '../../database/schema';
import {
  PuntosEmisionRepository,
  type PuntoConEstablecimiento,
} from './puntos-emision.repository';
import { TipoComprobante, type Ambiente } from '../sri/constants';
import {
  CreatePuntoEmisionDto,
  UpdatePuntoEmisionDto,
  PuntoEmisionResponseDto,
  SecuencialResponseDto,
  UpdateSecuencialDto,
} from './dto';

// Mapeo de códigos a descripciones legibles
const TIPO_COMPROBANTE_LABELS: Record<string, string> = {
  [TipoComprobante.FACTURA]: 'Factura',
  [TipoComprobante.NOTA_CREDITO]: 'Nota de Crédito',
  [TipoComprobante.NOTA_DEBITO]: 'Nota de Débito',
  [TipoComprobante.GUIA_REMISION]: 'Guía de Remisión',
  [TipoComprobante.COMPROBANTE_RETENCION]: 'Comprobante de Retención',
};

// Todo punto nuevo arranca con un secuencial por cada tipo
const TIPOS_COMPROBANTE: string[] = [
  TipoComprobante.FACTURA,
  TipoComprobante.NOTA_CREDITO,
  TipoComprobante.NOTA_DEBITO,
  TipoComprobante.GUIA_REMISION,
  TipoComprobante.COMPROBANTE_RETENCION,
];

@Injectable()
export class PuntosEmisionService {
  private readonly logger = new Logger(PuntosEmisionService.name);

  constructor(private readonly repository: PuntosEmisionRepository) {}

  /**
   * Listar puntos de emisión de un emisor
   */
  async findAll(
    emisorId: string,
    ambiente: Ambiente,
  ): Promise<PuntoEmisionResponseDto[]> {
    const rows = await this.repository.findManyByEmisor(emisorId);

    return Promise.all(
      rows.map(async (row) =>
        this.mapToResponse(
          row,
          await this.getSecuencialesMap(row.id, ambiente),
        ),
      ),
    );
  }

  /**
   * Obtener un punto de emisión específico
   */
  async findOne(
    emisorId: string,
    puntoEmisionId: string,
    ambiente: Ambiente,
  ): Promise<PuntoEmisionResponseDto> {
    const row = await this.repository.findOne(emisorId, puntoEmisionId);

    if (!row) {
      throw new NotFoundException(`Punto de emisión no encontrado`);
    }

    const secuenciales = await this.getSecuencialesMap(
      puntoEmisionId,
      ambiente,
    );
    return this.mapToResponse(row, secuenciales);
  }

  /**
   * Crear un nuevo punto de emisión
   * Si el establecimiento no existe, lo crea automáticamente
   * Usa transacción para garantizar atomicidad
   */
  async create(
    emisorId: string,
    dto: CreatePuntoEmisionDto,
    ambiente: Ambiente,
  ): Promise<PuntoEmisionResponseDto> {
    // Verificar que el emisor existe (fuera de la transacción — solo lectura)
    if (!(await this.repository.emisorExists(emisorId))) {
      throw new NotFoundException(`Emisor con ID ${emisorId} no encontrado`);
    }

    // Verificar si ya existe el punto de emisión
    const existing = await this.repository.existsByCodigo(
      emisorId,
      dto.establecimiento,
      dto.puntoEmision,
    );

    if (existing) {
      throw new ConflictException(
        `Ya existe un punto de emisión ${dto.establecimiento}-${dto.puntoEmision} para este emisor`,
      );
    }

    // La dirección aparece en los comprobantes: no se crea un establecimiento sin ella
    if (
      !dto.direccionEstablecimiento?.trim() &&
      !(await this.repository.establecimientoExists(
        emisorId,
        dto.establecimiento,
      ))
    ) {
      throw new BadRequestException(
        `La dirección es obligatoria para crear el establecimiento ${dto.establecimiento}`,
      );
    }

    const { id, establecimientoCreado } =
      await this.repository.createConSecuenciales({
        emisorId,
        establecimiento: dto.establecimiento,
        direccion: dto.direccionEstablecimiento?.trim() || null,
        puntoEmision: dto.puntoEmision,
        descripcion: dto.descripcion || null,
        tiposComprobante: TIPOS_COMPROBANTE,
      });

    if (establecimientoCreado) {
      this.logger.log(
        `Establecimiento ${dto.establecimiento} creado para emisor ${emisorId}`,
      );
    }
    this.logger.log(
      `Punto de emisión ${dto.establecimiento}-${dto.puntoEmision} creado con secuenciales inicializados`,
    );

    return this.findOne(emisorId, id, ambiente);
  }

  /**
   * Actualizar un punto de emisión
   */
  async update(
    emisorId: string,
    puntoEmisionId: string,
    dto: UpdatePuntoEmisionDto,
    ambiente: Ambiente,
  ): Promise<PuntoEmisionResponseDto> {
    // Verificar que existe y pertenece al emisor
    await this.findOne(emisorId, puntoEmisionId, ambiente);

    // Actualizar establecimiento si cambió la dirección
    if (dto.direccionEstablecimiento !== undefined) {
      await this.repository.updateDireccion(
        puntoEmisionId,
        dto.direccionEstablecimiento,
      );
    }

    // Actualizar punto de emisión
    const changes: PuntosEmisionUpdate = {
      descripcion: dto.descripcion,
      estado: dto.estado === undefined ? undefined : dto.estado.toUpperCase(),
    };
    if (Object.values(changes).some((value) => value !== undefined)) {
      await this.repository.update(puntoEmisionId, changes);
    }

    this.logger.log(`Punto de emisión ${puntoEmisionId} actualizado`);
    return this.findOne(emisorId, puntoEmisionId, ambiente);
  }

  /**
   * Inactivar un punto de emisión
   */
  async delete(
    emisorId: string,
    puntoEmisionId: string,
    ambiente: Ambiente,
  ): Promise<PuntoEmisionResponseDto> {
    const punto = await this.findOne(emisorId, puntoEmisionId, ambiente);

    if (punto.estado === 'INACTIVO') {
      throw new BadRequestException('El punto de emisión ya está inactivo');
    }

    await this.repository.update(puntoEmisionId, { estado: 'INACTIVO' });

    this.logger.log(`Punto de emisión ${puntoEmisionId} inactivado`);
    return this.findOne(emisorId, puntoEmisionId, ambiente);
  }

  /**
   * Obtener todos los secuenciales de un emisor (todos los puntos)
   */
  async getAllSecuencialesByEmisor(
    emisorId: string,
    ambiente: Ambiente,
  ): Promise<
    Array<
      SecuencialResponseDto & { establecimiento: string; puntoEmision: string }
    >
  > {
    const rows = await this.repository.findSecuencialesByEmisor(
      emisorId,
      ambiente,
    );

    return rows.map((row) => ({
      ...this.mapSecuencial(row),
      establecimiento: row.establecimiento,
      puntoEmision: row.punto_emision,
    }));
  }

  /**
   * Obtener secuenciales de un punto de emisión
   */
  async getSecuenciales(
    emisorId: string,
    puntoEmisionId: string,
    ambiente: Ambiente,
  ): Promise<SecuencialResponseDto[]> {
    // Verificar que el punto pertenece al emisor
    await this.findOne(emisorId, puntoEmisionId, ambiente);

    const rows = await this.repository.findSecuenciales(
      puntoEmisionId,
      ambiente,
    );
    return rows.map((row) => this.mapSecuencial(row));
  }

  /**
   * Actualizar un secuencial específico
   */
  async updateSecuencial(
    emisorId: string,
    puntoEmisionId: string,
    tipoComprobante: string,
    dto: UpdateSecuencialDto,
    ambiente: Ambiente,
  ): Promise<SecuencialResponseDto> {
    // Verificar que el punto pertenece al emisor
    await this.findOne(emisorId, puntoEmisionId, ambiente);

    // Validar que el tipo de comprobante existe
    if (!TIPO_COMPROBANTE_LABELS[tipoComprobante]) {
      throw new BadRequestException(
        `Tipo de comprobante ${tipoComprobante} no válido`,
      );
    }

    // Validar que el nuevo secuencial no sea negativo
    if (dto.ultimoSecuencial < 0) {
      throw new BadRequestException('El secuencial no puede ser negativo');
    }

    const row = await this.repository.updateSecuencial(
      puntoEmisionId,
      tipoComprobante,
      dto.ultimoSecuencial,
      ambiente,
    );

    if (!row) {
      throw new NotFoundException(
        `Secuencial ${tipoComprobante} no encontrado para este punto de emisión`,
      );
    }

    this.logger.log(
      `Secuencial ${tipoComprobante} del punto ${puntoEmisionId} actualizado a ${dto.ultimoSecuencial}`,
    );

    return this.mapSecuencial(row);
  }

  // ========== PRIVATE HELPERS ==========

  private async getSecuencialesMap(
    puntoEmisionId: string,
    ambiente: Ambiente,
  ): Promise<Record<string, number>> {
    const rows = await this.repository.findSecuenciales(
      puntoEmisionId,
      ambiente,
    );

    const map: Record<string, number> = {};
    for (const row of rows) {
      map[row.tipo_comprobante] = row.ultimo_secuencial ?? NaN;
    }
    return map;
  }

  private mapSecuencial(row: SecuencialesSelect): SecuencialResponseDto {
    const ultimoSecuencial = row.ultimo_secuencial ?? NaN;
    return {
      id: row.id,
      puntoEmisionId: row.punto_emision_id,
      tipoComprobante: row.tipo_comprobante,
      ambiente: row.ambiente,
      tipoDescripcion:
        TIPO_COMPROBANTE_LABELS[row.tipo_comprobante] || 'Desconocido',
      ultimoSecuencial,
      proximoSecuencial: ultimoSecuencial + 1,
      updatedAt: row.updated_at?.toISOString() as string,
    };
  }

  private mapToResponse(
    row: PuntoConEstablecimiento,
    secuenciales?: Record<string, number>,
  ): PuntoEmisionResponseDto {
    return {
      id: row.id,
      emisorId: row.emisor_id,
      establecimientoId: row.establecimiento_id,
      establecimiento: row.establecimiento,
      puntoEmision: row.punto_emision,
      direccion: row.direccion,
      descripcion: row.descripcion as string,
      estado: row.estado as string,
      createdAt: row.created_at?.toISOString() as string,
      secuenciales,
    };
  }
}
