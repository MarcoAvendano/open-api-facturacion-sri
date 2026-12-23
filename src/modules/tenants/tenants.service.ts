import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ACCESO_CAMBIADO,
  type AccesoCambiado,
} from '../../common/events/acceso.events';
import type { TenantsSelect, TenantsUpdate } from '../../database/schema';
import { TenantsRepository } from './tenants.repository';
import {
  CreateTenantDto,
  UpdateTenantDto,
  TenantResponseDto,
  QueryTenantsDto,
  PaginatedTenantsResponseDto,
  TenantEstado,
} from './dto';

@Injectable()
export class TenantsService {
  private readonly logger = new Logger(TenantsService.name);

  constructor(
    private readonly repository: TenantsRepository,
    private readonly configService: ConfigService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async findAll(query: QueryTenantsDto): Promise<PaginatedTenantsResponseDto> {
    const limit = query.limit ?? 20;

    // Una fila de más indica si hay otra página
    const result = await this.repository.findMany({
      q: query.q,
      cursor: query.cursor,
      plan: query.plan,
      estado: query.estado,
      limit: limit + 1,
    });

    const hasMore = result.length > limit;
    const rows = hasMore ? result.slice(0, limit) : result;
    const nextCursor = hasMore ? rows[rows.length - 1].id : null;

    return {
      data: rows.map((row) => this.mapToResponse(row)),
      nextCursor,
      hasMore,
    };
  }

  async findOne(id: string): Promise<TenantResponseDto> {
    const tenant = await this.repository.findById(id);

    if (!tenant) {
      throw new NotFoundException(`Tenant con ID ${id} no encontrado`);
    }

    return this.mapToResponse(tenant);
  }

  async create(dto: CreateTenantDto): Promise<TenantResponseDto> {
    // El plan por defecto viene de la configuración centralizada
    const planDefault = this.configService.get<string>('tenants.defaultPlan');
    if (!planDefault) {
      throw new InternalServerErrorException(
        'TENANT_DEFAULT_PLAN no está configurado',
      );
    }

    const tenant = await this.repository.create({
      nombre: dto.nombre,
      plan: dto.plan ?? planDefault,
      estado: TenantEstado.ACTIVO,
    });

    this.logger.log(`Tenant creado: ${dto.nombre}`);
    return this.mapToResponse(tenant);
  }

  async update(id: string, dto: UpdateTenantDto): Promise<TenantResponseDto> {
    const tenant = await this.findOne(id);

    const changes: TenantsUpdate = {
      nombre: dto.nombre,
      plan: dto.plan,
      estado: dto.estado,
    };

    if (Object.values(changes).every((value) => value === undefined)) {
      return this.findOne(id);
    }

    await this.repository.update(id, changes);
    if (dto.estado && dto.estado !== TenantEstado.ACTIVO) {
      this.notifyAccessLost(tenant.id);
    }

    this.logger.log(`Tenant actualizado: ${id}`);
    return this.findOne(id);
  }

  async delete(id: string): Promise<TenantResponseDto> {
    const tenant = await this.findOne(id);

    if (tenant.estado === 'INACTIVO') {
      throw new BadRequestException(`El tenant ya se encuentra inactivo`);
    }

    // Bloquear inactivación si tiene emisores activos (comportamiento configurable)
    const allowDeleteWithEmisores = this.configService.get<boolean>(
      'tenants.allowDeleteWithEmisores',
      false,
    );

    if (
      !allowDeleteWithEmisores &&
      tenant.emisoresCount &&
      tenant.emisoresCount > 0
    ) {
      throw new ConflictException(
        `No se puede inactivar el tenant: tiene ${tenant.emisoresCount} emisor(es) activo(s). ` +
          `Configure TENANT_ALLOW_DELETE_WITH_EMISORES=true para forzarlo.`,
      );
    }

    if (tenant.emisoresCount && tenant.emisoresCount > 0) {
      this.logger.warn(
        `Tenant ${id} inactivado con ${tenant.emisoresCount} emisores activos (flag ALLOW_DELETE_WITH_EMISORES=true)`,
      );
    }

    await this.repository.update(id, { estado: TenantEstado.INACTIVO });
    this.notifyAccessLost(tenant.id);

    this.logger.log(`Tenant inactivado: ${id}`);
    return this.findOne(id);
  }

  /** Con el id de la base: el de la URL puede venir en mayúsculas. */
  private notifyAccessLost(tenantId: string): void {
    const cambio: AccesoCambiado = { tenantId };
    this.eventEmitter.emit(ACCESO_CAMBIADO, cambio);
  }

  private mapToResponse(
    row: TenantsSelect & { emisores_count?: number },
  ): TenantResponseDto {
    return {
      id: row.id,
      nombre: row.nombre,
      plan: row.plan as string,
      estado: row.estado as string,
      createdAt: row.created_at?.toISOString() as string,
      updatedAt: row.updated_at?.toISOString() as string,
      emisoresCount: row.emisores_count ?? 0,
    };
  }
}
