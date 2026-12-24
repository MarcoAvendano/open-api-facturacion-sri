import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ApiKeysRepository, type ApiKeyConTenant } from './api-keys.repository';
import {
  AdminApiKeyResponseDto,
  PaginatedApiKeysResponseDto,
  QueryApiKeysDto,
} from './dto';

/** Consulta y revocación de las keys de cualquier tenant, para SUPERADMIN. */
@Injectable()
export class AdminApiKeysService {
  private readonly logger = new Logger(AdminApiKeysService.name);

  constructor(private readonly repository: ApiKeysRepository) {}

  async findAll(query: QueryApiKeysDto): Promise<PaginatedApiKeysResponseDto> {
    const limit = query.limit ?? 20;
    // Una fila de más indica si hay otra página
    const rows = await this.repository.findMany({ ...query, limit: limit + 1 });
    const hasMore = rows.length > limit;
    const data = rows.slice(0, limit).map((row) => this.toResponse(row));
    return {
      data,
      nextCursor: hasMore ? data[data.length - 1].id : null,
      hasMore,
    };
  }

  async revoke(id: string, actorId: string): Promise<AdminApiKeyResponseDto> {
    const row = await this.repository.revokeAny(id);
    if (!row) {
      throw new NotFoundException(
        `API key con ID ${id} no encontrada o ya revocada`,
      );
    }
    this.logger.log(
      `API key revocada: ${id} (tenant ${row.tenant_id}, por SUPERADMIN ${actorId})`,
    );
    return this.toResponse(row);
  }

  private toResponse(row: ApiKeyConTenant): AdminApiKeyResponseDto {
    return {
      id: row.id,
      nombre: row.nombre,
      ambiente: row.ambiente,
      keyHint: row.key_hint,
      estado: row.estado,
      tenantId: row.tenant_id,
      tenantNombre: row.tenant_nombre,
      expiraAt: row.expira_at,
      ultimoUsoAt: row.ultimo_uso_at,
      revocadaAt: row.revocada_at,
      createdAt: row.created_at,
    };
  }
}
