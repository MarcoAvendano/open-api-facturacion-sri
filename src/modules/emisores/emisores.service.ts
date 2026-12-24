import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import type { EmisoresInsert, EmisoresUpdate } from '../../database/schema';
import { EmisoresRepository, type EmisorPublico } from './emisores.repository';
import {
  CreateEmisorDto,
  UpdateEmisorDto,
  EmisorResponseDto,
  QueryEmisoresDto,
  PaginatedEmisoresResponseDto,
  EmisorEstado,
} from './dto';
import { tipoDeLogo } from './logo';
import * as forge from 'node-forge';
import { EncryptionService } from '../../common/services/encryption.service';
import { JwtPayload, UserRole } from '../auth/dto/auth.dto';

const EMISOR_DE_OTRO_TENANT = 'El emisor ya pertenece a otro tenant';
const TENANT_CON_EMISOR = 'El tenant ya tiene un emisor';

/** Violación del índice único indicado. */
const esDuplicado = (
  error: { code?: string; constraint?: string },
  constraint: string,
) => error.code === '23505' && error.constraint === constraint;

@Injectable()
export class EmisoresService {
  private readonly logger = new Logger(EmisoresService.name);

  constructor(
    private readonly repository: EmisoresRepository,
    private readonly encryptionService: EncryptionService,
  ) {}

  /**
   * Convierte ambiente legible a código SRI.
   * No tiene fallback silencioso — lanza BadRequestException si el valor es inválido.
   */
  private toAmbienteCodigo(ambiente: string): string {
    const map: Record<string, string> = {
      pruebas: '1',
      produccion: '2',
      '1': '1',
      '2': '2',
    };
    const code = map[ambiente?.toLowerCase()];
    if (!code) {
      throw new BadRequestException(
        `Ambiente inválido: "${ambiente}". Use: pruebas, produccion, 1 ó 2`,
      );
    }
    return code;
  }

  /**
   * Convierte código SRI a texto legible
   */
  private toAmbienteTexto(codigo: string): string {
    return codigo === '2' ? 'produccion' : 'pruebas';
  }

  /**
   * Normaliza estado a mayúsculas.
   * El valor ya viene validado por @IsEnum(EmisorEstado) en el DTO.
   */
  private toEstadoNormalizado(estado: string): string {
    return estado.toUpperCase();
  }

  async findAll(
    query: QueryEmisoresDto,
  ): Promise<PaginatedEmisoresResponseDto> {
    const limit = query.limit ?? 20;
    const cursor = query.cursor;

    // Default to ACTIVO state filter to avoid leakage of inactives by default
    const rows = await this.repository.findPage({
      estado: query.estado ?? EmisorEstado.ACTIVO,
      tenantId: query.tenantId,
      cursor,
      limit: limit + 1,
    });

    return this.toPage(rows, limit);
  }

  private toPage(
    result: EmisorPublico[],
    limit: number,
  ): PaginatedEmisoresResponseDto {
    const hasMore = result.length > limit;
    const rows = hasMore ? result.slice(0, limit) : result;
    const nextCursor = hasMore ? rows[rows.length - 1].id : null;

    return {
      data: rows.map((row) => this.mapToResponse(row)),
      nextCursor,
      hasMore,
    };
  }

  /**
   * FIX P3: Listar emisores filtrados por tenant — previene data leakage
   */
  async findAllByTenant(
    tenantId: string,
    query: QueryEmisoresDto,
  ): Promise<PaginatedEmisoresResponseDto> {
    const limit = query.limit ?? 20;
    const cursor = query.cursor;

    // Default to ACTIVO state filter
    const rows = await this.repository.findPageByTenant(tenantId, {
      estado: query.estado ?? EmisorEstado.ACTIVO,
      cursor,
      limit: limit + 1,
    });

    return this.toPage(rows, limit);
  }

  /**
   * FIX P3: Acceso seguro a un emisor — verifica que pertenece al tenant del usuario
   */
  async findOneSecured(
    id: string,
    user: JwtPayload,
  ): Promise<EmisorResponseDto> {
    const emisor = await this.findOne(id);

    // SUPERADMIN puede ver cualquier emisor
    if (user.rol === UserRole.SUPERADMIN) {
      return emisor;
    }

    // Verificar que el emisor pertenece al tenant del usuario
    if (!emisor.tenantId || emisor.tenantId !== user.tenantId) {
      throw new ForbiddenException('No tienes acceso a este emisor');
    }

    return emisor;
  }

  async findOne(id: string): Promise<EmisorResponseDto> {
    const row = await this.repository.findById(id);

    if (!row) {
      throw new NotFoundException(`Emisor con ID ${id} no encontrado`);
    }

    return this.mapToResponse(row);
  }

  /**
   * Valida que un emisorId pertenece al tenant del usuario.
   * SUPERADMIN tiene acceso a todos. Lanza ForbiddenException si no tiene acceso.
   * Retorna el emisor validado.
   */
  async validateEmisorAccess(
    emisorId: string,
    user: JwtPayload,
  ): Promise<EmisorResponseDto> {
    const emisor = await this.findOne(emisorId);
    this.assertMismoTenant(emisor, user, `emisor ${emisorId}`);
    return emisor;
  }

  /**
   * Valida que el emisor de un RUC pertenece al tenant del usuario.
   * SUPERADMIN tiene acceso a todos. Lanza ForbiddenException si no tiene acceso.
   * Retorna el emisor validado.
   */
  async validateRucAccess(
    ruc: string,
    user: JwtPayload,
  ): Promise<EmisorResponseDto> {
    const emisor = await this.findByRuc(ruc);

    if (!emisor) {
      throw new NotFoundException(`Emisor con RUC ${ruc} no encontrado`);
    }

    this.assertMismoTenant(emisor, user, `RUC ${ruc}`);
    return emisor;
  }

  /** Un emisor sin tenant es solo de SUPERADMIN. */
  private assertMismoTenant(
    emisor: EmisorResponseDto,
    user: JwtPayload,
    recurso: string,
  ): void {
    if (user.rol === UserRole.SUPERADMIN) return;

    if (!user.tenantId || emisor.tenantId !== user.tenantId) {
      this.logger.warn(
        `IDOR blocked: user ${user.sub} (tenant ${user.tenantId}) tried to access ${recurso} (tenant ${emisor.tenantId})`,
      );
      throw new ForbiddenException('No tienes acceso a este emisor');
    }
  }

  async findByRuc(ruc: string): Promise<EmisorResponseDto | null> {
    const row = await this.repository.findByRuc(ruc);

    if (!row) {
      return null;
    }

    return this.mapToResponse(row);
  }

  /**
   * Obtiene todos los emisores que pertenecen a un tenant específico.
   * Retorna solo emisores activos.
   */
  async findByTenantId(tenantId: string): Promise<EmisorResponseDto[]> {
    const rows = await this.repository.findActivosByTenant(tenantId);

    return rows.map((row) => this.mapToResponse(row));
  }

  async create(dto: CreateEmisorDto): Promise<EmisorResponseDto> {
    // Verificar si ya existe
    const existing = await this.findByRuc(dto.ruc);
    if (existing) {
      throw new BadRequestException(`Ya existe un emisor con RUC ${dto.ruc}`);
    }

    // Si no se especifica ambiente, lanza error explícito
    if (!dto.ambiente) {
      throw new BadRequestException(
        'El campo ambiente es requerido. Use: pruebas, produccion, 1 ó 2',
      );
    }

    const nuevo: EmisoresInsert = {
      ruc: dto.ruc,
      razon_social: dto.razonSocial,
      nombre_comercial: dto.nombreComercial || null,
      direccion_matriz: dto.direccionMatriz,
      obligado_contabilidad: dto.obligadoContabilidad ?? false,
      contribuyente_especial: dto.contribuyenteEspecial || null,
      agente_retencion: dto.agenteRetencion || null,
      contribuyente_rimpe: dto.contribuyenteRimpe ?? false,
      ambiente: this.toAmbienteCodigo(dto.ambiente),
      estado: EmisorEstado.ACTIVO,
      tenant_id: dto.tenantId || null,
    };
    const created = await this.repository
      .create(nuevo)
      .catch(async (error: { code?: string; constraint?: string }) => {
        const sinCupo = esDuplicado(error, 'emisores_tenant_id_key');
        // Otra petición creó el RUC después de la comprobación. Si además
        // ocupó el tenant, PostgreSQL puede informar solo esto último
        if (
          esDuplicado(error, 'emisores_ruc_key') ||
          (sinCupo && (await this.findByRuc(dto.ruc)))
        ) {
          throw new BadRequestException(
            `Ya existe un emisor con RUC ${dto.ruc}`,
          );
        }
        if (sinCupo) throw new ConflictException(TENANT_CON_EMISOR);
        throw error;
      });

    this.logger.log(`Emisor creado: ${dto.ruc} - ${dto.razonSocial}`);
    return this.findOne(created.id);
  }

  async update(id: string, dto: UpdateEmisorDto): Promise<EmisorResponseDto> {
    // Verificar que existe
    const emisor = await this.findOne(id);

    // Solo se asigna a un emisor sin tenant; null o ausente no desasigna
    const tenantId = dto.tenantId?.toLowerCase();
    if (tenantId && emisor.tenantId && emisor.tenantId !== tenantId) {
      throw new BadRequestException(EMISOR_DE_OTRO_TENANT);
    }
    const asignar = emisor.tenantId ? undefined : tenantId;

    const changes: EmisoresUpdate = {
      razon_social: dto.razonSocial,
      nombre_comercial: dto.nombreComercial,
      direccion_matriz: dto.direccionMatriz,
      obligado_contabilidad: dto.obligadoContabilidad,
      contribuyente_especial: dto.contribuyenteEspecial,
      agente_retencion: dto.agenteRetencion,
      contribuyente_rimpe: dto.contribuyenteRimpe,
      ambiente:
        dto.ambiente === undefined
          ? undefined
          : this.toAmbienteCodigo(dto.ambiente),
      // El estado ya viene validado por @IsEnum en el DTO
      estado:
        dto.estado === undefined
          ? undefined
          : this.toEstadoNormalizado(dto.estado),
    };

    if (asignar) {
      await this.asignarTenant(id, asignar, changes);
    } else if (Object.values(changes).every((value) => value === undefined)) {
      return this.findOne(id);
    } else {
      await this.repository.update(id, changes);
    }

    this.logger.log(`Emisor actualizado: ${id}`);
    return this.findOne(id);
  }

  private async asignarTenant(
    id: string,
    tenantId: string,
    changes: EmisoresUpdate,
  ): Promise<void> {
    const asignado = await this.repository
      .asignarTenant(id, tenantId, changes)
      .catch((error: { code?: string; constraint?: string }) => {
        if (esDuplicado(error, 'emisores_tenant_id_key')) {
          throw new ConflictException(TENANT_CON_EMISOR);
        }
        throw error;
      });
    if (asignado) return;

    // No se escribió nada: se averigua por qué
    const actual = await this.findOne(id);
    if (actual.tenantId && actual.tenantId !== tenantId) {
      throw new BadRequestException(EMISOR_DE_OTRO_TENANT);
    }
    throw new NotFoundException(
      `Tenant con ID ${tenantId} no encontrado o inactivo`,
    );
  }

  async delete(id: string): Promise<EmisorResponseDto> {
    // Verificar que existe
    const emisor = await this.findOne(id);

    // Verificar si ya está inactivo
    if (emisor.estado.toUpperCase() === 'INACTIVO') {
      throw new BadRequestException(`El emisor ya se encuentra inactivo`);
    }

    // Eliminación lógica: cambiar estado a inactivo
    await this.repository.update(id, { estado: 'INACTIVO' });

    this.logger.log(`Emisor inactivado: ${id}`);
    return this.findOne(id);
  }

  async uploadCertificado(
    id: string,
    file: Buffer,
    password: string,
  ): Promise<EmisorResponseDto> {
    // Verificar que existe
    await this.findOne(id);

    // Validar el certificado P12
    let certificateInfo: { validoHasta: Date; sujeto: string };
    try {
      certificateInfo = this.extractCertificateInfo(file, password);
    } catch (error: unknown) {
      // Tipado correcto de error en catch
      const msg =
        error instanceof Error
          ? error.message
          : 'Error desconocido al procesar el certificado';
      throw new BadRequestException(`Error al procesar el certificado: ${msg}`);
    }

    // Guardar el certificado
    await this.repository.saveCertificado(id, {
      certificado_p12: file,
      certificado_password_encrypted:
        await this.encryptionService.encrypt(password),
      certificado_valido_hasta: certificateInfo.validoHasta,
      certificado_sujeto: certificateInfo.sujeto,
    });

    this.logger.log(`Certificado cargado para emisor: ${id}`);
    return this.findOne(id);
  }

  async deleteCertificado(id: string): Promise<EmisorResponseDto> {
    // Verificar que existe
    await this.findOne(id);

    await this.repository.clearCertificado(id);

    this.logger.log(`Certificado eliminado para emisor: ${id}`);
    return this.findOne(id);
  }

  async saveLogo(id: string, archivo: Buffer): Promise<EmisorResponseDto> {
    const tipo = tipoDeLogo(archivo);
    if (!tipo) {
      throw new BadRequestException('El logo debe ser una imagen PNG o JPEG');
    }
    await this.repository.update(id, { logo: archivo, logo_tipo: tipo });

    this.logger.log(`Logo cargado para emisor: ${id}`);
    return this.findOne(id);
  }

  async getLogo(id: string): Promise<{ contenido: Buffer; tipo: string }> {
    const fila = await this.repository.findLogo(id);
    if (!fila?.logo || !fila.logo_tipo) {
      throw new NotFoundException('El emisor no tiene logo');
    }
    return { contenido: fila.logo, tipo: fila.logo_tipo };
  }

  async deleteLogo(id: string): Promise<EmisorResponseDto> {
    await this.repository.update(id, { logo: null, logo_tipo: null });

    this.logger.log(`Logo eliminado para emisor: ${id}`);
    return this.findOne(id);
  }

  private extractCertificateInfo(
    p12Buffer: Buffer,
    password: string,
  ): { validoHasta: Date; sujeto: string } {
    const p12Asn1 = forge.asn1.fromDer(p12Buffer.toString('binary'));
    const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, password);

    const certBags = p12.getBags({ bagType: forge.pki.oids.certBag });
    const certBag = certBags[forge.pki.oids.certBag];

    if (!certBag || certBag.length === 0) {
      throw new Error('No se encontró certificado en el archivo P12');
    }

    const cert = certBag[0].cert;
    if (!cert) {
      throw new Error('Certificado inválido');
    }

    const validoHasta = cert.validity.notAfter;
    const sujeto = cert.subject.attributes
      .map((attr) => `${String(attr.shortName)}=${String(attr.value)}`)
      .join(', ');

    return { validoHasta, sujeto };
  }

  private mapToResponse(row: EmisorPublico): EmisorResponseDto {
    return {
      id: row.id,
      ruc: row.ruc,
      razonSocial: row.razon_social,
      nombreComercial: row.nombre_comercial as string | undefined,
      direccionMatriz: row.direccion_matriz,
      obligadoContabilidad: row.obligado_contabilidad as boolean,
      contribuyenteEspecial: row.contribuyente_especial as string | undefined,
      agenteRetencion: row.agente_retencion as string | undefined,
      contribuyenteRimpe: row.contribuyente_rimpe as boolean,
      ambiente: row.ambiente as string,
      estado: row.estado as string,
      tenantId: row.tenant_id as string | undefined,
      tieneCertificado: row.tiene_certificado,
      certificadoValidoHasta: row.certificado_valido_hasta?.toISOString(),
      certificadoSujeto: row.certificado_sujeto as string | undefined,
      tieneLogo: row.tiene_logo,
      createdAt: row.created_at?.toISOString() as string,
      updatedAt: row.updated_at?.toISOString() as string,
    };
  }
}
